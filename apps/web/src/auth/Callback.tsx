import { useAuth0 } from "@auth0/auth0-react";
import { useEffect } from "react";
import { Navigate, useSearchParams } from "react-router";

import { reportError } from "../observability/reportError";
import { authErrorCode } from "./authErrorCode";

import { AuthError } from "../screens/AuthError";
import { Spinner } from "../ui/Spinner";

/**
 * `/callback` (Spec 04.0 §5, AC6). `@auth0/auth0-react` runs the PKCE code
 * exchange on provider mount and then fires `onRedirectCallback`, which
 * navigates away to a clean path (`makeOnRedirectCallback` in `app/router`).
 *
 * This element only covers what happens while that is in flight or when it
 * fails:
 * - `useAuth0().error` or an Auth0 `?error=` param → `<AuthError/>`.
 * - exchange in flight (`isLoading`, or a `?code=` still on the URL) → spinner.
 * - neither (a direct visit with nothing to exchange) → bounce to `/`.
 */
export function Callback() {
  const { isLoading, error } = useAuth0();
  const [params] = useSearchParams();
  const errorParam = params.get("error");

  // Refactor 2 PR 3b §4.3: a failed sign-in is reported once per failure (keyed on it, not on every render), with
  // the Auth0 code only if it is on the allow-list; never the description, which a crafted link can fill. It waits for
  // the SDK: `BootstrapGate` already holds this screen until then, but an `?error=` seen mid-load would otherwise be
  // reported once alone and again with the SDK's error.
  useEffect(() => {
    if (isLoading) return;
    if (error) reportError(error, { source: "auth", op: "callback", code: authErrorCode(error) });
    else if (errorParam !== null) reportError(new SignInRefused(), { source: "auth", op: "callback", code: authErrorCode({ error: errorParam }) });
  }, [isLoading, error, errorParam]);

  if (error || errorParam) {
    const description =
      error instanceof Error
        ? error.message
        : (params.get("error_description") ?? undefined);
    return <AuthError description={description} />;
  }

  if (isLoading || params.has("code")) {
    return <Spinner label="Signing you in…" />;
  }

  return <Navigate to="/" replace />;
}

/** What a report says when the failure is only an `?error=` in the URL: no stack, and none of the URL's text. */
class SignInRefused extends Error {
  constructor() {
    super("sign-in refused");
    this.name = "SignInRefused";
    this.stack = undefined;
  }
}
