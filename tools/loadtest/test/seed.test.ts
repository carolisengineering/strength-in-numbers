import { describe, expect, it } from "vitest";
import { RoutineCreateSchema } from "@sin/core";
import { ensureSeeded } from "../src/node/seed.ts";
import { accountEmail, accountIds } from "../src/node/accounts.ts";
import { FakeApi } from "./fake-api.ts";
import type { Api, ApiResponse } from "../src/node/api.ts";
import { eachAccount } from "../src/node/each-account.ts";
import { politeApis } from "../src/node/polite.ts";

describe("AC23 — seeding is idempotent", () => {
  it("creates the routine once and returns the same id on a second run", async () => {
    const api = new FakeApi();
    const first = await ensureSeeded(api);
    const second = await ensureSeeded(api);
    expect(api.calls.filter((c) => c === "POST /v1/routines")).toHaveLength(1);
    expect(second).toEqual(first);
  });

  it("minor 582 — ensureSeeded returns only the routine, on the create path and the found path", async () => {
    const api = new FakeApi();
    const created = await ensureSeeded(api);
    expect(created).toEqual({ routineId: expect.any(String) });
    expect(await ensureSeeded(api)).toEqual({ routineId: created.routineId });
  });

  it("the posted body uses the catalog's ids and passes the create schema", async () => {
    const api = new FakeApi();
    let posted: unknown;
    const post = api.post.bind(api);
    api.post = async (path, body) => {
      posted = body;
      return post(path, body);
    };
    await ensureSeeded(api);
    expect(RoutineCreateSchema.safeParse(posted).success).toBe(true);
    const ids = new Set(api.catalog.map((e) => e.id));
    for (const item of (posted as { items: { exerciseId: string }[] }).items) expect(ids.has(item.exerciseId)).toBe(true);
  });

  it("fails clearly when the catalog is missing a key", async () => {
    const api = new FakeApi();
    api.catalog = api.catalog.filter((e) => e.catalogKey !== "pull-up");
    await expect(ensureSeeded(api)).rejects.toThrow(/pull-up/);
  });
});

describe("refactor 2 PR 4a §2.1 — a failed seeding request names its request id", () => {
  it("a list that answers 500 rejects with the method, path, status and request id", async () => {
    const api = new FakeApi();
    api.forced.set("GET /v1/routines", 500);
    await expect(ensureSeeded(api)).rejects.toThrow(/^GET \/v1\/routines answered 500 \(request fake-\d+\)$/);
  });

  it("a create that answers 503 says POST", async () => {
    const api = new FakeApi();
    api.forced.set("POST /v1/routines", 503);
    await expect(ensureSeeded(api)).rejects.toThrow(/^POST \/v1\/routines answered 503 \(request fake-\d+\)$/);
  });
});

describe("refactor 2 PR 4a Review focus 3 — a 429 that outlasts the polite retries during seeding", () => {
  it("names the account, the rate-limited type and the last attempt's request id", async () => {
    let t = 0;
    let attempt = 0;
    const limited = async (): Promise<ApiResponse> => {
      attempt += 1;
      return { status: 429, body: { type: "https://strengthinnumbers.app/problems/rate-limited" }, requestId: `r-${attempt}`, retryAfterS: 1 };
    };
    const api: Api = { get: limited, post: limited, patch: limited, del: limited };
    const [polite] = politeApis([api], { minIntervalMs: 200, maxRetries: 2, now: () => t, sleep: async (ms) => void (t += ms) });
    await expect(eachAccount([polite!], ensureSeeded)).rejects.toThrow(/^account #1: GET \/v1\/routines answered 429 \(rate-limited, request r-3\)$/);
    expect(attempt).toBe(3);
  });
});

describe("accounts", () => {
  it("are loadtest|001… with an example.test address (spec §7)", () => {
    expect(accountIds(3)).toEqual(["loadtest|001", "loadtest|002", "loadtest|003"]);
    expect(accountEmail("loadtest|042")).toBe("loadtest+042@example.test");
  });
});
