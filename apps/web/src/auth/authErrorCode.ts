/**
 * Refactor 2 PR 3b §4.3: the Auth0 error codes a report may name. Auth0's errors carry a machine code in `error`
 * beside a description that can hold anything (a crafted link's text included); only the code is reported, and only
 * if it is one of these. React-free.
 */
export const AUTH_ERROR_CODES = [
  "login_required",
  "consent_required",
  "interaction_required",
  "invalid_grant",
  "missing_refresh_token",
  "access_denied",
  "unauthorized",
  "invalid_request",
  "timeout",
  "mfa_required",
  "state_mismatch",
  // The SPA SDK's handleRedirectCallback when no sign-in transaction is stored (a stale or replayed /callback).
  "missing_transaction",
] as const;

export type AuthErrorCode = (typeof AUTH_ERROR_CODES)[number] | "other";

/** The `error` property of an Auth0 error if it is on the list, else `other`. */
export function authErrorCode(cause: unknown): AuthErrorCode {
  if (typeof cause !== "object" || cause === null) return "other";
  const code: unknown = (cause as { error?: unknown }).error;
  return typeof code === "string" && (AUTH_ERROR_CODES as readonly string[]).includes(code) ? (code as AuthErrorCode) : "other";
}
