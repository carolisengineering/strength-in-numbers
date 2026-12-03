import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { createMemoryRouter, RouterProvider } from "react-router";
import { vi } from "vitest";

import { resetConfigCache } from "../config";
import { ProfileScreen } from "../features/me/ProfileScreen";
import { ME_QUERY_KEY } from "../features/me/useMe";
import { API_BASE_URL, ME, makeTestQueryClient } from "./env";

export { API_BASE_URL, ME, stubWebEnv as stubAccountEnv } from "./env";
export const EXPORT_URL = `${API_BASE_URL}/v1/account/export`;
export const ACCOUNT_URL = `${API_BASE_URL}/v1/account`;
export const ME_URL = `${API_BASE_URL}/v1/me`;
export const EXPORT_FILENAME = "strength-in-numbers-export-2026-10-14.json";

export function unstubAccountEnv(): void {
  resetConfigCache();
  vi.unstubAllEnvs();
}

export const problem = (status: number, slug: string, headers: Record<string, string> = {}) =>
  new HttpResponse(
    JSON.stringify({ type: `https://strengthinnumbers.app/problems/${slug}`, title: slug, status, detail: "d", instance: "req-1" }),
    { status, headers: { "content-type": "application/problem+json", ...headers } },
  );

export const exportOk = (body = '{"formatVersion":1}') =>
  http.get(EXPORT_URL, () =>
    new HttpResponse(body, {
      status: 200,
      headers: { "content-type": "application/json", "content-disposition": `attachment; filename="${EXPORT_FILENAME}"` },
    }),
  );

export const deleteOk = (purgeEligibleAt = "2026-11-13T02:00:00.000Z") =>
  http.delete(ACCOUNT_URL, () => HttpResponse.json({ deletedAt: "2026-10-14T02:00:00.000Z", purgeEligibleAt }, { status: 202 }));

/** No `staleTime`, unlike the workout harness's. */
export function makeQueryClient(): QueryClient {
  return makeTestQueryClient();
}

/** ProfileScreen alone, `["me"]` pre-seeded (no /v1/me request), inside a memory router (useSession needs one). */
export function renderProfile(queryClient = makeQueryClient()) {
  queryClient.setQueryData(ME_QUERY_KEY, ME);
  const router = createMemoryRouter([{ path: "/", element: <ProfileScreen /> }]);
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { queryClient };
}
