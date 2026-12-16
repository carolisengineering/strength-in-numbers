import type { Exercise } from "@sin/core";
import { describe, expect, it, vi } from "vitest";

import type { ApiClient } from "../../api/client";
import { ApiError } from "../../api/problem";
import { memoryStorageAdapter } from "../../storage/storage";
import { deferred } from "../../test/workoutHarness";
import { createCatalogStore } from "./catalogStore";
import { CatalogRefreshError, refreshCatalogOrThrow } from "./refreshCatalogOrThrow";
import { blankProblem } from "../../test/problems";

const okBody = (exercises: Exercise[], syncToken: string) => ({ exercises, syncToken });
const serverError = (requestId: string) => blankProblem(500, { requestId });

function setup() {
  const request = vi.fn<(path: string, options?: { cache?: RequestCache }) => Promise<unknown>>();
  const store = createCatalogStore({
    api: { request } as unknown as Pick<ApiClient, "request" | "post" | "patch" | "delete">,
    storage: memoryStorageAdapter(),
    userId: "018f4e8a-1c2d-4f3a-8b6c-9d0e1f2a3b4c",
    now: () => 1_000_000,
  });
  return { store, request };
}

describe("minor 1190 — refreshCatalogOrThrow", () => {
  it("minor 1190: resolves when the refresh lands", async () => {
    const { store, request } = setup();
    request.mockResolvedValueOnce(okBody([], "1.100"));
    await expect(refreshCatalogOrThrow(store, true)).resolves.toBeUndefined();
  });

  it("minor 1190: rejects with a CatalogRefreshError saying why", async () => {
    const { store, request } = setup();
    request.mockRejectedValueOnce(ApiError.network("req-n", new TypeError("Failed to fetch")));
    const error = await refreshCatalogOrThrow(store, true).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CatalogRefreshError);
    expect(error).toMatchObject({ network: true, requestId: "req-n", message: "catalog refresh failed" });
  });

  it("minor 1190: a forced refresh queued behind a failing run resolves when its own run lands (Review focus 1)", async () => {
    const { store, request } = setup();
    const held = deferred<unknown>();
    request.mockReturnValueOnce(held.promise).mockResolvedValueOnce(okBody([], "1.100"));
    const first = store.refresh(true);
    const queued = refreshCatalogOrThrow(store, true);
    held.reject(serverError("req-first"));
    await first;
    await expect(queued).resolves.toBeUndefined();
    expect(store.lastRefreshFailure()).toBeNull();
  });

  it("minor 1190: a forced refresh queued behind a landing run rejects with its own run's failure (Review focus 1)", async () => {
    const { store, request } = setup();
    const held = deferred<unknown>();
    request.mockReturnValueOnce(held.promise).mockRejectedValueOnce(serverError("req-second"));
    const first = store.refresh(true);
    const queued = refreshCatalogOrThrow(store, true).catch((e: unknown) => e);
    held.resolve(okBody([], "1.100"));
    await first;
    expect(await queued).toMatchObject({ network: false, requestId: "req-second" });
  });
});
