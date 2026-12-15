import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { API_BASE_URL, ME, makeQueryClient, stubAccountEnv, unstubAccountEnv } from "../../test/accountHarness";
import { auth } from "../../test/authStub";
import { HEVY_TEMPLATES_URL, HEVY_USER_INFO_URL, USER_ID, VALID_KEY, clearHevyKey, setInstantPacing } from "../../test/hevyHarness";
import { server } from "../../test/msw/server";
import { observability } from "../../test/observabilityStub";
import { ME_QUERY_KEY } from "../me/useMe";
import { hevyKeyStore } from "./keyStore";
import { useHevyMapping } from "./mapping/useHevyMapping";
import { useHevyTemplates } from "./mapping/useHevyTemplates";
import { useHevyLink } from "./send/useHevyLink";
import { useHevyUser } from "./useHevyUser";

const MAPPING_URL = `${API_BASE_URL}/v1/hevy/mapping`;
const STATUS_URL = `${API_BASE_URL}/v1/hevy/status`;
const LINK_URL = `${API_BASE_URL}/v1/workouts/w1/hevy-link`;

function wrapperFor(queryClient: QueryClient) {
  queryClient.setQueryData(ME_QUERY_KEY, ME);
  return function Wrapper({ children }: { children: ReactNode }) {
    const router = createMemoryRouter([{ path: "/", element: <>{children}</> }]);
    return (
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    );
  };
}

beforeEach(() => {
  stubAccountEnv();
  auth.state.getAccessTokenSilently = vi.fn().mockResolvedValue("test-token");
  setInstantPacing();
  clearHevyKey();
  hevyKeyStore.set(USER_ID, VALID_KEY, { remember: false });
  server.use(http.get(STATUS_URL, () => HttpResponse.json({ enabled: true, pairCount: 0, linkCount: 0, recordsStale: false })));
});
afterEach(() => {
  clearHevyKey();
  vi.restoreAllMocks();
  unstubAccountEnv();
});

const reports = () => observability.reportError.mock.calls.map(([, context]) => context);

/** Renders the read, waits for it to fail, and gives the reports made. */
async function failedRead(use: () => { isError: boolean }, times = 1) {
  const queryClient = makeQueryClient();
  const wrapper = wrapperFor(queryClient);
  const hooks = Array.from({ length: times }, () => renderHook(use, { wrapper }));
  for (const { result } of hooks) await waitFor(() => expect(result.current.isError).toBe(true));
  return reports();
}

describe("refactor 2 PR 3b §4.3 — every Hevy read reports under the Hevy rule", () => {
  describe("the mapping (this app's API)", () => {
    it("a reply the app can't read is reported once under hevy / load-mapping", async () => {
      server.use(http.get(MAPPING_URL, () => HttpResponse.json({ pairs: "nope" })));
      expect(await failedRead(() => useHevyMapping())).toEqual([{ source: "hevy", op: "load-mapping" }]);
    });

    it("two screens reading the same failure report it once", async () => {
      server.use(http.get(MAPPING_URL, () => HttpResponse.json({ pairs: "nope" })));
      expect(await failedRead(() => useHevyMapping(), 2)).toEqual([{ source: "hevy", op: "load-mapping" }]);
    });

    it.each([
      ["a 404", () => HttpResponse.json({ type: "about:blank", title: "t", status: 404 }, { status: 404 })],
      ["a 500", () => HttpResponse.json({ type: "about:blank", title: "t", status: 500 }, { status: 500 })],
      ["a network failure", () => HttpResponse.error()],
    ])("%s is expected and not reported", async (_name, reply) => {
      server.use(http.get(MAPPING_URL, reply));
      expect(await failedRead(() => useHevyMapping())).toEqual([]);
    });
  });

  describe("the templates (Hevy)", () => {
    it("a reply the app can't read is reported once under hevy / load-templates", async () => {
      server.use(http.get(HEVY_TEMPLATES_URL, () => HttpResponse.json({ nope: true })));
      expect(await failedRead(() => useHevyTemplates())).toEqual([{ source: "hevy", op: "load-templates" }]);
    });

    it("a key Hevy refuses is expected and not reported", async () => {
      server.use(http.get(HEVY_TEMPLATES_URL, () => HttpResponse.json({ error: "x" }, { status: 401 })));
      expect(await failedRead(() => useHevyTemplates())).toEqual([]);
    });
  });

  describe("who the key signs in as (Hevy)", () => {
    it("a reply the app can't read is reported once under hevy / load-hevy-user", async () => {
      server.use(http.get(HEVY_USER_INFO_URL, () => HttpResponse.json({ nope: true })));
      expect(await failedRead(() => useHevyUser())).toEqual([{ source: "hevy", op: "load-hevy-user" }]);
    });

    it.each([
      ["a key Hevy refuses", () => HttpResponse.json({ error: "x" }, { status: 401 })],
      ["a network failure", () => HttpResponse.error()],
    ])("%s is expected and not reported", async (_name, reply) => {
      server.use(http.get(HEVY_USER_INFO_URL, reply));
      expect(await failedRead(() => useHevyUser())).toEqual([]);
    });
  });

  describe("a workout's link (this app's API)", () => {
    it("a reply the app can't read is reported once under hevy-send / load-hevy-link", async () => {
      server.use(http.get(LINK_URL, () => HttpResponse.json({ state: "nope" })));
      expect(await failedRead(() => useHevyLink("w1"))).toEqual([{ source: "hevy-send", op: "load-hevy-link" }]);
    });

    it("a 404 is expected and not reported", async () => {
      server.use(http.get(LINK_URL, () => HttpResponse.json({ type: "about:blank", title: "t", status: 404 }, { status: 404 })));
      expect(await failedRead(() => useHevyLink("w1"))).toEqual([]);
    });
  });
});
