import { describe, expect, it } from "vitest";

import { AUTH_ERROR_CODES, authErrorCode } from "./authErrorCode";

describe("refactor 2 PR 3b §4.3 — an Auth0 error's code, from an allow-list", () => {
  it.each(AUTH_ERROR_CODES)("%s passes through", (code) => {
    expect(authErrorCode({ error: code })).toBe(code);
    expect(authErrorCode(Object.assign(new Error("x"), { error: code }))).toBe(code);
  });

  it.each([
    ["a code not on the list", { error: "<script>" }],
    ["a number", { error: 401 }],
    ["no error property", { message: "x" }],
    ["a string", "invalid_grant"],
    ["null", null],
    ["undefined", undefined],
  ])("%s gives other", (_name, cause) => {
    expect(authErrorCode(cause)).toBe("other");
  });

  it("missing_transaction (a sign-in return with no stored transaction, Auth0 SPA SDK) passes through (PR #510 owner call)", () => {
    expect(authErrorCode({ error: "missing_transaction" })).toBe("missing_transaction");
  });

  it("the list is the plan's eleven codes and missing_transaction", () => {
    expect([...AUTH_ERROR_CODES].sort()).toEqual(
      [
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
        "missing_transaction",
      ].sort(),
    );
  });
});
