import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { localStorageAdapter, memoryStorageAdapter, type StorageAdapter } from "../storage/storage";
import { observability } from "../test/observabilityStub";
import { logoutAndClear, receiveSignOut } from "./logout";
import { SESSION_ENDED_KEY } from "../storage/clearUserData";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

describe("AC20 — logoutAndClear", () => {
  it("clears user data before calling Auth0 logout with returnTo = the site origin", () => {
    const storage = memoryStorageAdapter({
      "sin:catalog:v1:user-a": "{}",
      theme: "dark",
    });
    let keysAtLogout: string[] | undefined;
    const auth0Logout = vi.fn(() => {
      keysAtLogout = storage.keys();
      return Promise.resolve();
    });

    logoutAndClear(auth0Logout, storage);

    // Spec 06.6 AC25: the session-ended marker is kept too (no id in it).
    expect(keysAtLogout).toEqual(["theme", SESSION_ENDED_KEY]);
    expect(auth0Logout).toHaveBeenCalledTimes(1);
    expect(auth0Logout).toHaveBeenCalledWith({
      logoutParams: { returnTo: window.location.origin },
    });
  });

  it("AC13 — blocks user-data writes before it starts clearing", () => {
    let wroteDuringClear: string | null = "unset";
    const probing: StorageAdapter = {
      get: () => null,
      set: () => undefined,
      remove: () => undefined,
      keys: () => {
        localStorageAdapter().set("sin:catalog:v1:probe", "late write");
        wroteDuringClear = window.localStorage.getItem("sin:catalog:v1:probe");
        return [];
      },
    };

    logoutAndClear(vi.fn(() => Promise.resolve()), probing);

    expect(wroteDuringClear).toBeNull();
  });

  it("still logs out when storage throws", () => {
    const throwing: StorageAdapter = {
      get: () => null,
      set: () => undefined,
      remove: () => undefined,
      keys: () => {
        throw new Error("denied");
      },
    };
    const auth0Logout = vi.fn(() => Promise.resolve());

    expect(() => logoutAndClear(auth0Logout, throwing)).not.toThrow();
    expect(auth0Logout).toHaveBeenCalledTimes(1);
  });

  it("is the only non-test source file that builds Auth0 logoutParams", () => {
    const offenders = sourceFiles(SRC)
      .filter((file) => readFileSync(file, "utf8").includes("logoutParams"))
      .map((file) => relative(SRC, file));

    expect(offenders).toEqual([join("auth", "logout.ts")]);
  });
});

describe("refactor 2 PR 3b §4.4 — a clear that fails is reported, and the logout still happens", () => {
  it("reported under user-data / remove", () => {
    const error = new Error("keys refused");
    const storage = { ...memoryStorageAdapter(), keys: () => {
      throw error;
    } };
    const auth0Logout = vi.fn(() => Promise.resolve());
    logoutAndClear(auth0Logout, storage);
    expect(auth0Logout).toHaveBeenCalledTimes(1);
    expect(observability.reportError.mock.calls).toEqual([[error, { source: "user-data", op: "remove" }]]);
  });
});

describe("13.2 AC23 — every sign-out empties the telemetry batch without sending", () => {
  it.each([
    ["an account-deleted sign-out (no mode)", undefined],
    ["a deliberate sign-out", { kind: "deliberate", userId: "user-a" }],
    ["a forced sign-out", { kind: "forced" }],
  ] as const)("%s stops the sender before Auth0 unloads the page", (_label, mode) => {
    const auth0Logout = vi.fn(() => Promise.resolve());
    logoutAndClear(auth0Logout, memoryStorageAdapter(), mode);
    expect(observability.stopTelemetry).toHaveBeenCalledTimes(1);
    expect(observability.stopTelemetry.mock.invocationCallOrder[0]!).toBeLessThan(auth0Logout.mock.invocationCallOrder[0]!);
  });

  it("another tab's sign-out stops it too", () => {
    const auth0Logout = vi.fn(() => Promise.resolve());
    receiveSignOut(auth0Logout);
    expect(observability.stopTelemetry).toHaveBeenCalledTimes(1);
    expect(observability.stopTelemetry.mock.invocationCallOrder[0]!).toBeLessThan(auth0Logout.mock.invocationCallOrder[0]!);
  });
});
