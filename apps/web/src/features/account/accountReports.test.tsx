import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../api/problem";
import { routes } from "../../app/router";
import { auth } from "../../test/authStub";
import { ME_URL, makeQueryClient, stubAccountEnv, unstubAccountEnv } from "../../test/accountHarness";
import { server } from "../../test/msw/server";
import { observability } from "../../test/observabilityStub";
import { catalogHandlers, createWorkoutFake } from "../../test/workoutFake";
import { reportMeUnexpected } from "../me/reportMe";
import { useUpdateMe } from "../me/useUpdateMe";
import { reportAccountUnexpected } from "./reportAccount";
import { useDeleteAccount } from "./useDeleteAccount";
import { useExportAccount } from "./useExportAccount";

const api = vi.hoisted(() => ({ patch: vi.fn(), delete: vi.fn(), requestBlob: vi.fn(), get: vi.fn() }));
vi.mock("../../auth/useApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/useApi")>();
  // The hooks under test get the stub; the app's own tree (the me gate) keeps the real client.
  return { ...actual, useApi: () => (useRealApi.on ? actual.useApi() : api) };
});
const useRealApi = vi.hoisted(() => ({ on: false }));

const teapot = () => new ApiError({ status: 418, type: "about:blank", title: "t", requestId: "req-1" });
const network = () => ApiError.network("req-1", new TypeError("fetch failed"));
const deleted = () => new ApiError({ status: 403, type: "https://strengthinnumbers.app/problems/account-deleted", title: "t", requestId: "req-1" });

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}>{children}</QueryClientProvider>
);
const reports = () => observability.reportError.mock.calls;

beforeEach(() => {
  useRealApi.on = false;
  for (const fn of Object.values(api)) fn.mockReset();
});

describe("refactor 2 PR 3b §4.3 — the me and account reporters", () => {
  it.each([
    ["me", reportMeUnexpected, "update-me"],
    ["account", reportAccountUnexpected, "delete-account"],
  ] as const)("%s reports an unknown kind under its own source", (source, report, op) => {
    const error = teapot();
    (report as (op: string, error: unknown) => void)(op, error);
    expect(reports()).toEqual([[error, { source, op }]]);
  });

  it.each([
    ["a network failure", network()],
    ["403 account-deleted, the account feature's own slug", deleted()],
    ["a lost session", ApiError.sessionExpired("req-1", new Error("login_required"))],
  ])("neither reports %s", (_name, error) => {
    reportMeUnexpected("update-me", error);
    reportAccountUnexpected("delete-account", error);
    expect(reports()).toEqual([]);
  });
});

describe("refactor 2 PR 3b §4.3 — Profile save, account delete and the export request report an unknown failure", () => {
  it.each([
    ["an unknown kind reports", teapot, 1],
    ["a network failure does not", network, 0],
  ] as const)("Profile save: %s (update-me)", async (_name, make, count) => {
    const error = make();
    api.patch.mockRejectedValue(error);
    const { result } = renderHook(() => useUpdateMe(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ displayName: "X" }).catch(() => undefined);
    });
    expect(reports()).toEqual(count ? [[error, { source: "me", op: "update-me" }]] : []);
  });

  it.each([
    ["an unknown kind reports", teapot, 1],
    ["a network failure does not", network, 0],
  ] as const)("account delete: %s (delete-account)", async (_name, make, count) => {
    const error = make();
    api.delete.mockRejectedValue(error);
    const { result } = renderHook(() => useDeleteAccount(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ timeZone: "UTC" }).catch(() => undefined);
    });
    expect(reports()).toEqual(count ? [[error, { source: "account", op: "delete-account" }]] : []);
  });

  it.each([
    ["an unknown kind reports", teapot, 1],
    ["a network failure does not", network, 0],
  ] as const)("the export request: %s (export-account)", async (_name, make, count) => {
    const error = make();
    api.requestBlob.mockRejectedValue(error);
    const { result } = renderHook(() => useExportAccount(), { wrapper });
    await act(async () => result.current.exportNow());
    await waitFor(() => expect(result.current.state.status).toBe("error"));
    expect(reports()).toEqual(count ? [[error, { source: "account", op: "export-account" }]] : []);
  });
});

describe("refactor 2 PR 3b §4.3 — the me gate reports an unknown failure (load-me)", () => {
  beforeEach(() => {
    useRealApi.on = true;
    stubAccountEnv();
    auth.state.isAuthenticated = true;
    auth.state.getAccessTokenSilently = vi.fn().mockResolvedValue("test-token");
    server.use(...createWorkoutFake().handlers, ...catalogHandlers([]));
  });
  afterEach(() => unstubAccountEnv());

  function renderGate() {
    const router = createMemoryRouter(routes, { initialEntries: ["/app/profile"] });
    render(<QueryClientProvider client={makeQueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
  }

  it("an unknown kind is reported once under me / load-me, and the retry screen shows", async () => {
    server.use(http.get(ME_URL, () => HttpResponse.json({ type: "about:blank", title: "t", status: 418 }, { status: 418 })));
    renderGate();
    await screen.findByTestId("retry-screen");
    await waitFor(() => expect(reports().filter(([, c]) => (c as { op: string }).op === "load-me")).toHaveLength(1));
    expect(reports().find(([, c]) => (c as { op: string }).op === "load-me")?.[1]).toEqual({ source: "me", op: "load-me" });
  });

  it("a network failure is not reported", async () => {
    server.use(http.get(ME_URL, () => HttpResponse.error()));
    renderGate();
    await screen.findByTestId("retry-screen");
    expect(reports().filter(([, c]) => (c as { op: string }).op === "load-me")).toEqual([]);
  });
});
