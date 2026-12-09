import { afterEach, describe, expect, it, vi } from "vitest";

import { resetConfigCache } from "../config";
import { makeQueryClient as makeAccountQueryClient, stubAccountEnv } from "./accountHarness";
import { API_BASE_URL, AUTH0_AUDIENCE, AUTH0_CLIENT_ID, ME, USER_ID, makeTestQueryClient, stubWebEnv } from "./env";
import { makeQueryClient as makeWorkoutQueryClient } from "./workoutHarness";

afterEach(() => {
  resetConfigCache();
  vi.unstubAllEnvs();
});

describe("makeTestQueryClient", () => {
  it("turns retries and window-focus refetches off, with no staleTime unless one is given", () => {
    const defaults = makeTestQueryClient().getDefaultOptions();
    expect(defaults.queries).toEqual({ retry: false, refetchOnWindowFocus: false });
    expect(defaults.mutations).toEqual({ retry: false });
    expect(makeTestQueryClient({ staleTime: 30_000 }).getDefaultOptions().queries?.staleTime).toBe(30_000);
  });

  it("each harness keeps its own staleTime: the workout harness 30 000, the account harness none", () => {
    expect(makeWorkoutQueryClient().getDefaultOptions().queries?.staleTime).toBe(30_000);
    expect(makeAccountQueryClient().getDefaultOptions().queries).not.toHaveProperty("staleTime");
  });
});

describe("stubWebEnv", () => {
  it("sets the env values the app's config reads", () => {
    stubWebEnv();
    expect(import.meta.env.VITE_API_BASE_URL).toBe(API_BASE_URL);
    expect(import.meta.env.VITE_AUTH0_DOMAIN).toBe("dev-tenant.us.auth0.com");
    expect(import.meta.env.VITE_AUTH0_CLIENT_ID).toBe("spaClient123");
    expect(import.meta.env.VITE_AUTH0_AUDIENCE).toBe("https://api.strengthinnumbers.app");
    expect(import.meta.env.VITE_APP_ENV).toBe("staging");
    // minor 939: the shared copies the tests import
    expect(AUTH0_CLIENT_ID).toBe("spaClient123");
    expect(AUTH0_AUDIENCE).toBe("https://api.strengthinnumbers.app");
  });

  it("is the account harness's stubAccountEnv under its other name", () => {
    expect(stubAccountEnv).toBe(stubWebEnv);
  });
});

describe("ME", () => {
  it("is the signed-in user the harnesses serve at /v1/me", () => {
    expect(ME.id).toBe(USER_ID);
    expect(ME).toEqual({
      id: USER_ID,
      email: "lifter@example.com",
      displayName: "Sam",
      unitPreference: "kg",
      timezone: "Europe/London",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
  });
});
