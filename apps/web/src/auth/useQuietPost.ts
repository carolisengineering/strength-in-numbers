import { useAuth0 } from "@auth0/auth0-react";
import { useMemo } from "react";

import { createQuietPost, type QuietPost } from "../api/quietPost";
import { getConfig } from "../config";

/**
 * Spec 13.2 AC22: binds the telemetry send to Auth0's cache only (`cacheMode: "cache-only"` resolves no token rather
 * than asking Auth0), so a telemetry send never refreshes a token. Memoized on `getAccessTokenSilently`, which the
 * provider keeps stable (see `useApi`).
 */
export function useQuietPost(): QuietPost {
  const { getAccessTokenSilently } = useAuth0();
  return useMemo(
    () =>
      createQuietPost({
        baseUrl: getConfig().VITE_API_BASE_URL,
        getCachedToken: () => getAccessTokenSilently({ cacheMode: "cache-only" }) as Promise<string | undefined>,
      }),
    [getAccessTokenSilently],
  );
}
