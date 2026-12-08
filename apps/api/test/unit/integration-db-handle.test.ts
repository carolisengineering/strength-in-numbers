// apps/api/test/unit/integration-db-handle.test.ts
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it, vi } from "vitest";
import { API_ROOT, rel } from "./helpers/ts-program.js";
import { IntegrationDbHandle, useIntegrationDb } from "../integration/db-lifecycle.js";
import type { AppIntegrationDb } from "../integration/helpers.js";

/** A stand-in for a started database: each field is a distinct marker, and `stop` counts its calls. */
function fakeDb(): AppIntegrationDb & { stops: number } {
  const db = {
    prisma: { marker: "prisma" } as unknown as PrismaClient,
    app: { marker: "app" } as unknown as PrismaClient,
    url: "postgres://owner@host/db",
    appUrl: "postgres://sin_app@host/db",
    container: undefined,
    stops: 0,
    stop: async () => {
      db.stops += 1;
    },
  };
  return db;
}

const GETTERS = ["prisma", "app", "url", "appUrl", "container"] as const;

describe("refactor 10b — the integration database handle", () => {
  it.each(GETTERS)("reading %s before beforeAll throws a clear message", (key) => {
    const handle = new IntegrationDbHandle();
    expect(() => handle[key]).toThrow("integration database used before beforeAll");
  });

  it.each(GETTERS)("after attach, %s is the started database's", (key) => {
    const handle = new IntegrationDbHandle();
    const db = fakeDb();
    handle.attach(db);
    expect(handle[key]).toBe(db[key]);
  });

  it("stop before attach resolves and does nothing", async () => {
    await expect(new IntegrationDbHandle().stop()).resolves.toBeUndefined();
  });

  it("stop after attach stops the started database once", async () => {
    const handle = new IntegrationDbHandle();
    const db = fakeDb();
    handle.attach(db);
    await handle.stop();
    expect(db.stops).toBe(1);
  });
});

// Review Focus 1: a skipped file still runs its hooks. Without RUN_INTEGRATION the helper's beforeAll starts nothing,
// and its afterEach truncate and afterAll stop must not touch the database it never started (either would throw here).
vi.stubEnv("RUN_INTEGRATION", "");
afterAll(() => {
  vi.unstubAllEnvs();
});

describe("refactor 10b — useIntegrationDb without RUN_INTEGRATION", () => {
  const db = useIntegrationDb({ truncate: "TRUNCATE nothing" });

  it("starts nothing, so the handle is still unattached", () => {
    expect(db.attached).toBe(false);
    expect(() => db.prisma).toThrow("integration database used before beforeAll");
  });

  it("a second test runs after the first one's truncate hook, which did nothing", () => {
    expect(db.attached).toBe(false);
  });
});

/** Every `.ts` file under `dir`, recursively. */
function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return tsFiles(path);
    return e.name.endsWith(".ts") ? [path] : [];
  });
}

describe("minor 932 — the handle is always truthy", () => {
  it("minor 932: no integration file tests its handle for truthiness", () => {
    const flagged: string[] = [];
    for (const file of tsFiles(join(API_ROOT, "test/integration"))) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/const (\w+) = use(?:Private)?IntegrationDb\(/g)) {
        if (new RegExp(`\\bif \\(!?${m[1]}\\)`).test(text)) flagged.push(rel(file));
      }
    }
    expect(flagged).toEqual([]);
  });
});
