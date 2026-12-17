import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  state: {
    isAuthenticated: true,
    loginWithRedirect: vi.fn(),
    logout: vi.fn(),
    getAccessTokenSilently: vi.fn(),
  },
}));

vi.mock("@auth0/auth0-react", () => ({
  useAuth0: () => auth.state,
}));

import { resetConfigCache } from "../config";
import { watchClient } from "../test/busy";
import { server } from "../test/msw/server";
import { useSession } from "./useSession";
import { API_BASE_URL, AUTH0_AUDIENCE, ME, stubWebEnv } from "../test/env";
import { quiet } from "../test/quiet";

let getCalls = 0;

beforeEach(() => {
  getCalls = 0;
  stubWebEnv();

  auth.state.isAuthenticated = true;
  auth.state.loginWithRedirect = vi.fn();
  auth.state.logout = vi.fn();
  auth.state.getAccessTokenSilently = vi.fn().mockResolvedValue("test-token");

  server.use(
    http.get(`${API_BASE_URL}/v1/me`, () => {
      getCalls += 1;
      return HttpResponse.json(ME, { status: 200 });
    }),
  );
});

afterEach(() => {
  resetConfigCache();
  vi.unstubAllEnvs();
});

function renderSession(path = "/app/profile") {
  const queryClient = watchClient(new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  return renderHook(() => useSession(), { wrapper });
}

describe("AC4 — useSession() surface (Spec 04.1 §2 / §6.3)", () => {
  it("exposes the [\"me\"] query body as user and the Auth0 isAuthenticated flag", async () => {
    const { result } = renderSession();

    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.user).toBeUndefined(); // query pending
    await waitFor(() => expect(result.current.user).toEqual(ME));
  });

  it("login() delegates to the shared login() helper with the current path + search as returnTo", () => {
    const { result } = renderSession("/app/history/123?tab=sets");

    result.current.login();

    expect(auth.state.loginWithRedirect).toHaveBeenCalledTimes(1);
    expect(auth.state.loginWithRedirect).toHaveBeenCalledWith({
      appState: { returnTo: "/app/history/123?tab=sets" },
      authorizationParams: {
        audience: AUTH0_AUDIENCE,
        redirect_uri: `${window.location.origin}/callback`,
        scope: "openid profile email offline_access",
      },
    });
  });

  it("logout() calls Auth0 logout with returnTo = the site origin", () => {
    const { result } = renderSession();

    result.current.logout();

    expect(auth.state.logout).toHaveBeenCalledTimes(1);
    expect(auth.state.logout).toHaveBeenCalledWith({
      logoutParams: { returnTo: window.location.origin },
    });
  });

  it("reports isAuthenticated=false and no user on a public route — and never requests /v1/me", async () => {
    auth.state.isAuthenticated = false;
    const { result } = renderSession("/");

    expect(result.current.isAuthenticated).toBe(false);
    expect(result.current.user).toBeUndefined();
    await quiet();
    expect(getCalls).toBe(0);
    expect(auth.state.getAccessTokenSilently).not.toHaveBeenCalled();
  });
});

describe("AC20 — useSession().logout clears user data (Spec 06.0)", () => {
  it("removes user-scoped keys before the Auth0 logout", () => {
    window.localStorage.setItem("sin:catalog:v1:user-a", "{}");
    window.localStorage.setItem("sin:recents:v1:user-a", "{}");
    window.localStorage.setItem("theme", "dark");
    const { result } = renderSession();

    result.current.logout();

    expect(auth.state.logout).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem("sin:catalog:v1:user-a")).toBeNull();
    expect(window.localStorage.getItem("sin:recents:v1:user-a")).toBeNull();
    expect(window.localStorage.getItem("theme")).toBe("dark");
    window.localStorage.clear();
  });
});

describe("06.7 AC9 — useSession().logout is the deliberate sign-out", () => {
  it("clears the signed-in user's outbox file and the legacy one, and keeps another user's", async () => {
    window.localStorage.setItem(`sin:workout:outbox:${ME.id}`, "{}");
    window.localStorage.setItem("sin:workout:outbox:someone-else", "{}");
    window.localStorage.setItem("sin:workout:outbox", "{}");
    const { result } = renderSession();
    await waitFor(() => expect(result.current.user?.id).toBe(ME.id));

    result.current.logout();

    expect(window.localStorage.getItem(`sin:workout:outbox:${ME.id}`)).toBeNull();
    expect(window.localStorage.getItem("sin:workout:outbox")).toBeNull();
    expect(window.localStorage.getItem("sin:workout:outbox:someone-else")).toBe("{}");
    window.localStorage.clear();
  });
});
