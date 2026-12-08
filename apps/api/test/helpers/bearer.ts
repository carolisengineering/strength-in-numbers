/**
 * A bearer header for tests whose verifier is a `fakeVerifier`, and the same with a JSON body. This module imports
 * nothing, so the telemetry tests can load it before the app (importing `build-test-app.ts` loads the app first);
 * `build-test-app.ts` re-exports both. Every test uses these rather than its own copy (minor 928).
 */
export const BEARER: Readonly<{ authorization: string }> = { authorization: "Bearer test-token" };
export const BEARER_JSON: Readonly<{ authorization: string; "content-type": string }> = {
  ...BEARER,
  "content-type": "application/json",
};
