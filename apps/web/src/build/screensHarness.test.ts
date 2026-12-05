import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { filesUnder } from "../test/sourceScan";

// Spec 17.0 §6.10: the screenshot harness lives in apps/web/scripts/screens and must stay a dev tool.
const WEB = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SRC = join(WEB, "src");
const HARNESS = join(WEB, "scripts", "screens");

describe("AC18 — the screenshot harness is portable", () => {
  it("names no machine-specific path", () => {
    const offenders = filesUnder(HARNESS, /\.(mjs|js|md)$/).filter((f) => /\/Users\/|\/home\/|[A-Z]:\\\\/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("is a package script that writes into the gitignored .screens directory", () => {
    const pkg = JSON.parse(readFileSync(join(WEB, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts.screens).toBe("node scripts/screens/run.mjs");
    expect(readFileSync(join(WEB, "..", "..", ".gitignore"), "utf8")).toMatch(/^apps\/web\/\.screens\/$/m);
  });
});

describe("AC19 — the harness's fake Auth0 cannot reach production", () => {
  it("is aliased only by the harness's own Vite config", () => {
    expect(readFileSync(join(HARNESS, "vite.config.mjs"), "utf8")).toContain("fake-auth0-react.js");
    expect(readFileSync(join(WEB, "vite.config.ts"), "utf8")).not.toMatch(/scripts\/screens|fake-auth0/);
  });

  it("is never referenced from src/**", () => {
    const offenders = filesUnder(SRC, /\.(ts|tsx|css)$/)
      .filter((f) => !f.endsWith("screensHarness.test.ts"))
      .filter((f) => /scripts\/screens|fake-auth0-react/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("carries the marker that assert-build-output searches dist/ for", () => {
    const marker = "sin-screens-harness-fake-auth";
    expect(readFileSync(join(HARNESS, "fake-auth0-react.js"), "utf8")).toContain(marker);
    expect(readFileSync(join(WEB, "scripts", "assert-build-output.mjs"), "utf8")).toContain(marker);
  });
});

describe("#459 — one fixed instant", () => {
  it("data.mjs exports FIXED_NOW and reads no wall clock", () => {
    const data = readFileSync(join(HARNESS, "data.mjs"), "utf8");
    expect(data).toContain('export const FIXED_NOW = Date.parse("2026-06-10T15:30:00.000Z");');
    expect(data).not.toMatch(/Date\.now\(\)|new Date\(\)/);
  });

  it("the fake API stamps times from FIXED_NOW, not the wall clock", () => {
    expect(readFileSync(join(HARNESS, "capture.mjs"), "utf8")).not.toContain("new Date().toISOString()");
  });
});
