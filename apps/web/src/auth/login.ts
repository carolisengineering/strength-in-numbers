import type { RedirectLoginOptions } from "@auth0/auth0-react";

import { getConfig } from "../config";
import { reportError } from "../observability/reportError";
import { authErrorCode } from "./authErrorCode";
import { authRedirectUri } from "./Auth0ProviderWithNavigate";

export type LoginWithRedirect = (
  options?: RedirectLoginOptions,
) => Promise<void>;

/**
 * Shared login trigger (Spec 04.0 §5 / §6.8, AC5). `Landing` (the "Log in"
 * button) and `PublicEntry` (the session-resume bridge) both call this, so the
 * PKCE parameters — `audience`, the `/callback` `redirect_uri`, and a `scope`
 * that includes `offline_access` — are set in exactly one place and AC5 can
 * assert the `loginWithRedirect` spy args directly.
 *
 * Resolves `false` when the redirect couldn't start (reported here), `true` otherwise; it never rejects, so a caller
 * that ignores it trips no window net (refactor 2 PR 3b §4.5: `Landing` uses it to make Log in usable again).
 */
export function login(
  loginWithRedirect: LoginWithRedirect,
  returnTo = "/app",
): Promise<boolean> {
  const { VITE_AUTH0_AUDIENCE } = getConfig();
  // `Promise.resolve`: a test's stub may return nothing; the SDK always returns a promise.
  return Promise.resolve(
    loginWithRedirect({
      appState: { returnTo },
      authorizationParams: {
        audience: VITE_AUTH0_AUDIENCE,
        redirect_uri: authRedirectUri(),
        scope: "openid profile email offline_access",
      },
    }),
  ).then(
    () => true,
    (cause: unknown) => {
      // Refactor 2 PR 3b §4.3: the redirect couldn't start; reported with the allow-listed code only.
      reportError(cause, { source: "auth", op: "login", code: authErrorCode(cause) });
      return false;
    },
  );
}
