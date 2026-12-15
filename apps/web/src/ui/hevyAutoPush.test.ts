import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { clearUserData, isUserDataKey } from "../storage/clearUserData";
import { memoryStorageAdapter, type StorageAdapter } from "../storage/storage";
import { observability } from "../test/observabilityStub";
import { HEVY_AUTO_PUSH_KEY, isHevyAutoPushOn, resetHevyAutoPushForTests, setHevyAutoPush, useHevyAutoPushOn } from "./hevyAutoPush";

const throwing: StorageAdapter = {
  get: () => {
    throw new Error("blocked");
  },
  set: () => {
    throw new Error("blocked");
  },
  remove: () => {
    throw new Error("blocked");
  },
  keys: () => {
    throw new Error("blocked");
  },
};

describe("20.2 AC23 — the auto-push preference", () => {
  it("is off by default", () => {
    expect(isHevyAutoPushOn(memoryStorageAdapter())).toBe(false);
  });

  it("on stores exactly \"on\" under sin:pref:hevy-auto-push; off removes the key", () => {
    const storage = memoryStorageAdapter();
    setHevyAutoPush(true, storage);
    expect(HEVY_AUTO_PUSH_KEY).toBe("sin:pref:hevy-auto-push");
    expect(storage.get(HEVY_AUTO_PUSH_KEY)).toBe("on");
    expect(isHevyAutoPushOn(storage)).toBe(true);
    setHevyAutoPush(false, storage);
    expect(storage.get(HEVY_AUTO_PUSH_KEY)).toBeNull();
    expect(isHevyAutoPushOn(storage)).toBe(false);
  });

  it.each(["yes", "true", "off", "ON", ""])("a stored %j reads off", (value) => {
    expect(isHevyAutoPushOn(memoryStorageAdapter({ [HEVY_AUTO_PUSH_KEY]: value }))).toBe(false);
  });

  it("unreadable storage reads off; a failed write does not throw", () => {
    expect(isHevyAutoPushOn(throwing)).toBe(false);
    expect(() => setHevyAutoPush(true, throwing)).not.toThrow();
    expect(() => setHevyAutoPush(false, throwing)).not.toThrow();
  });

  it("is a device preference: not user data, so logout keeps it", () => {
    expect(isUserDataKey(HEVY_AUTO_PUSH_KEY)).toBe(false);
    const storage = memoryStorageAdapter({ [HEVY_AUTO_PUSH_KEY]: "on" });
    clearUserData(storage);
    expect(storage.get(HEVY_AUTO_PUSH_KEY)).toBe("on");
  });
});

const refuseSetItem = () =>
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("QuotaExceededError");
  });

describe("20.2 AC23 — a write the device's storage refuses", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setHevyAutoPush(false);
    window.localStorage.clear();
  });

  it("holds for this page view, so the switch and auto-push agree; a later successful write takes over", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    setHevyAutoPush(true);
    expect(window.localStorage.getItem(HEVY_AUTO_PUSH_KEY)).toBeNull();
    expect(isHevyAutoPushOn()).toBe(true);
    vi.restoreAllMocks();
    setHevyAutoPush(false);
    expect(isHevyAutoPushOn()).toBe(false);
    setHevyAutoPush(true);
    expect(window.localStorage.getItem(HEVY_AUTO_PUSH_KEY)).toBe("on");
    expect(isHevyAutoPushOn()).toBe(true);
  });

  describe("minor 902 — the test reset", () => {
    it("forgets a held choice", () => {
      refuseSetItem();
      setHevyAutoPush(true);
      resetHevyAutoPushForTests();
      expect(isHevyAutoPushOn()).toBe(false);
    });
  });
});

// Vitest runs a file's tests in order: the second reads what the first left once the web test setup has run.
describe("minor 902 — the web test setup forgets a held choice between tests", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("leaves a held 'on' behind", () => {
    refuseSetItem();
    setHevyAutoPush(true);
    expect(isHevyAutoPushOn()).toBe(true);
  });

  it("…and the next test reads off", () => {
    expect(isHevyAutoPushOn()).toBe(false);
  });
});

describe("minor 906 — a passed storage shares nothing with the device", () => {
  afterEach(() => window.localStorage.clear());

  it("useHevyAutoPushOn stays off and doesn't re-render on a passed storage's write", () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useHevyAutoPushOn();
    });
    const before = renders;
    act(() => setHevyAutoPush(true, memoryStorageAdapter()));
    expect(result.current).toBe(false);
    expect(renders).toBe(before);
  });
});

describe("refactor 2 PR 3b §4.4 — the device's refused write is reported once, named hevy-auto-push", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetHevyAutoPushForTests();
    window.localStorage.clear();
  });

  it("one report under device-preference / write, with preference hevy-auto-push", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    setHevyAutoPush(true);
    setHevyAutoPush(true);
    expect(observability.reportError.mock.calls).toEqual([
      [expect.any(Error), { source: "device-preference", op: "write", preference: "hevy-auto-push" }],
    ]);
  });
});
