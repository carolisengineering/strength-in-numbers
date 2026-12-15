import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetConfigCache } from "../config";
import { stubWebEnv } from "../test/env";
import { observability } from "../test/observabilityStub";
import { login } from "./login";

beforeEach(() => {
  stubWebEnv();
  resetConfigCache();
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetConfigCache();
});

describe("refactor 2 PR 3b §4.3 — a login that can't start is reported", () => {
  it("a loginWithRedirect that rejects reports login with the allow-listed code, and login() does not throw", async () => {
    const cause = Object.assign(new Error("popup blocked"), { error: "timeout" });
    const loginWithRedirect = vi.fn().mockRejectedValue(cause);
    expect(() => login(loginWithRedirect)).not.toThrow();
    await vi.waitFor(() => expect(observability.reportError).toHaveBeenCalledTimes(1));
    expect(observability.reportError).toHaveBeenCalledWith(cause, { source: "auth", op: "login", code: "timeout" });
  });

  it("a redirect that starts reports nothing", async () => {
    login(vi.fn().mockResolvedValue(undefined));
    await Promise.resolve();
    expect(observability.reportError).not.toHaveBeenCalled();
  });
});
