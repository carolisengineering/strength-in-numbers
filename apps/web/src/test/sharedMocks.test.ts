import { useAuth0 } from "@auth0/auth0-react";
import { describe, expect, it } from "vitest";

import { reportError } from "../observability/reportError";
import { track } from "../observability/track";
import { auth } from "./authStub";
import { observability } from "./observabilityStub";

// Refactor PR 11c: the setup file mocks these modules for every file. Each test below first checks it starts from the
// defaults, then changes them, so whichever runs second (in either order) fails if a change leaks.

const startsFresh = () => {
  expect(auth.state.isAuthenticated).toBe(true);
  expect(auth.state.isLoading).toBe(false);
  expect(auth.state.logout).not.toHaveBeenCalled();
  expect(observability.track).not.toHaveBeenCalled();
  expect(observability.reportError).not.toHaveBeenCalled();
};

describe("the shared auth and observability mocks", () => {
  it("an import of the app's modules sees them", () => {
    expect(useAuth0()).toBe(auth.state);
    expect(track).toBe(observability.track);
    expect(reportError).toBe(observability.reportError);
  });

  it("a sign-out and a report in one test …", () => {
    startsFresh();
    auth.state.isAuthenticated = false;
    auth.state.isLoading = true;
    auth.state.logout();
    track("profile_saved");
    reportError(new Error("x"));
  });

  it("… are gone in the next", () => {
    startsFresh();
    auth.state.isAuthenticated = false;
    reportError(undefined);
    track("profile_saved");
  });

  it("an implementation a test gave a spy is gone in the next", () => {
    startsFresh();
    expect(() => reportError(undefined)).not.toThrow();
    observability.reportError.mockImplementation(() => {
      throw new Error("leaked");
    });
  });
});
