import { useAuth0 } from "@auth0/auth0-react";
import { describe, expect, it, vi } from "vitest";

import { track } from "../observability/track";
import { auth } from "./authStub";
import { observability } from "./observabilityStub";

// Refactor PR 11c: a file's own mock of a module the setup file mocks replaces the setup file's.
const own = vi.hoisted(() => ({ state: { isAuthenticated: false, user: { sub: "own" } }, track: vi.fn() }));
vi.mock("@auth0/auth0-react", () => ({ useAuth0: () => own.state }));
vi.mock("../observability/track", () => ({ track: own.track }));

describe("a file's own mock wins over the setup file's", () => {
  it("useAuth0 and track are the file's own", () => {
    expect(useAuth0()).toBe(own.state);
    expect(useAuth0()).not.toBe(auth.state);
    expect(track).toBe(own.track);
    expect(track).not.toBe(observability.track);
  });
});
