import { renderHook } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TELEMETRY_PATH } from "../api/quietPost";
import { resetConfigCache } from "../config";
import { auth } from "../test/authStub";
import { API_BASE_URL, stubWebEnv } from "../test/env";
import { server } from "../test/msw/server";
import { useQuietPost } from "./useQuietPost";

beforeEach(() => stubWebEnv());
afterEach(() => {
  resetConfigCache();
  vi.unstubAllEnvs();
});

describe("13.2 AC22 — the telemetry send reads Auth0's cache only", () => {
  it("asks for a cached token and never a fresh one", async () => {
    auth.state.getAccessTokenSilently.mockResolvedValue("cached");
    server.use(http.post(`${API_BASE_URL}${TELEMETRY_PATH}`, () => new HttpResponse(null, { status: 204 })));
    const { result } = renderHook(() => useQuietPost());
    await expect(result.current("{}")).resolves.toEqual({ kind: "answered", status: 204 });
    expect(auth.state.getAccessTokenSilently).toHaveBeenCalledTimes(1);
    expect(auth.state.getAccessTokenSilently).toHaveBeenCalledWith({ cacheMode: "cache-only" });
  });

  it("returns the same function across re-renders", () => {
    const { result, rerender } = renderHook(() => useQuietPost());
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });
});
