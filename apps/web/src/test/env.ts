import { QueryClient } from "@tanstack/react-query";
import { vi } from "vitest";

import { resetConfigCache } from "../config";
import { watchClient } from "./busy";

/**
 * The web tests' environment, written once: the API origin, the signed-in user, the `/v1/me` body,
 * the env stub and the query client. `catalogHarness` and `accountHarness` re-export these, so an
 * older import keeps working.
 */
export const API_BASE_URL = "https://api.example.test";
export const USER_ID = "018f4e8a-1c2d-4f3a-8b6c-9d0e1f2a3b4c";

/** The `/v1/me` body for `USER_ID`. A test that needs another field spreads it: `{ ...ME, displayName: null }`. */
export const ME = {
  id: USER_ID,
  email: "lifter@example.com",
  displayName: "Sam",
  unitPreference: "kg",
  timezone: "Europe/London",
  createdAt: "2026-01-01T00:00:00.000Z",
} as const;

/** The Auth0 SPA client id and API audience `stubWebEnv` sets, for a test that checks what the app sends (minor 939). */
export const AUTH0_CLIENT_ID = "spaClient123";
export const AUTH0_AUDIENCE = "https://api.strengthinnumbers.app";

/** Call in `beforeEach`; pair with `vi.unstubAllEnvs()` + `resetConfigCache()` in `afterEach`. */
export function stubWebEnv(): void {
  resetConfigCache();
  vi.stubEnv("VITE_AUTH0_DOMAIN", "dev-tenant.us.auth0.com");
  vi.stubEnv("VITE_AUTH0_CLIENT_ID", AUTH0_CLIENT_ID);
  vi.stubEnv("VITE_AUTH0_AUDIENCE", AUTH0_AUDIENCE);
  vi.stubEnv("VITE_API_BASE_URL", API_BASE_URL);
  vi.stubEnv("VITE_APP_ENV", "staging");
}

/**
 * A query client with retries and window-focus refetches off. `staleTime` is set only when given:
 * the workout harness passes 30 000 (the app's own default), the account harness passes nothing.
 * `quiet()` watches it.
 */
export function makeTestQueryClient(opts: { staleTime?: number } = {}): QueryClient {
  return watchClient(new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
        ...(opts.staleTime === undefined ? {} : { staleTime: opts.staleTime }),
      },
      mutations: { retry: false },
    },
  }));
}
