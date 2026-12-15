import { afterEach, describe, expect, it, vi } from "vitest";

import { clearUserData, isUserDataKey } from "../storage/clearUserData";
import { memoryStorageAdapter, type StorageAdapter } from "../storage/storage";
import { observability } from "../test/observabilityStub";
import { KEEP_AWAKE_KEY, readKeepAwake, resetKeepAwakeForTests, setKeepAwake } from "./keepAwake";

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

describe("#108 — the keep-awake preference", () => {
  it("is on by default", () => {
    expect(readKeepAwake(memoryStorageAdapter())).toBe(true);
  });

  it("off is stored; on removes the key", () => {
    const storage = memoryStorageAdapter();
    setKeepAwake(false, storage);
    expect(storage.get(KEEP_AWAKE_KEY)).toBe("off");
    expect(readKeepAwake(storage)).toBe(false);
    setKeepAwake(true, storage);
    expect(storage.get(KEEP_AWAKE_KEY)).toBeNull();
    expect(readKeepAwake(storage)).toBe(true);
  });

  it("an unknown stored value, or unreadable storage, means on; a failed write does not throw", () => {
    expect(readKeepAwake(memoryStorageAdapter({ [KEEP_AWAKE_KEY]: "maybe" }))).toBe(true);
    expect(readKeepAwake(throwing)).toBe(true);
    expect(() => setKeepAwake(false, throwing)).not.toThrow();
  });

  it("is a device preference: logout keeps it", () => {
    expect(KEEP_AWAKE_KEY.startsWith("sin:pref:")).toBe(true);
    expect(isUserDataKey(KEEP_AWAKE_KEY)).toBe(false);
    const storage = memoryStorageAdapter({ [KEEP_AWAKE_KEY]: "off" });
    clearUserData(storage);
    expect(storage.get(KEEP_AWAKE_KEY)).toBe("off");
  });
});

describe("#108 — a choice the device's storage refuses holds for this page view", () => {
  const refuse = (method: "setItem" | "removeItem") =>
    vi.spyOn(Storage.prototype, method).mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });

  afterEach(() => {
    vi.restoreAllMocks();
    resetKeepAwakeForTests();
    window.localStorage.clear();
  });

  it("off holds when the write is refused, so the workout screen reads it", () => {
    refuse("setItem");
    setKeepAwake(false);
    expect(window.localStorage.getItem(KEEP_AWAKE_KEY)).toBeNull();
    expect(readKeepAwake()).toBe(false);
  });

  it("a later successful write clears the hold", () => {
    refuse("setItem");
    setKeepAwake(false);
    vi.restoreAllMocks();
    setKeepAwake(false);
    expect(window.localStorage.getItem(KEEP_AWAKE_KEY)).toBe("off");
    setKeepAwake(true);
    expect(window.localStorage.getItem(KEEP_AWAKE_KEY)).toBeNull();
    expect(readKeepAwake()).toBe(true);
  });

  it("turning it back on holds too when the removal is refused", () => {
    refuse("setItem");
    refuse("removeItem");
    setKeepAwake(false);
    setKeepAwake(true);
    expect(readKeepAwake()).toBe(true);
  });

  it("the test reset forgets a held choice", () => {
    refuse("setItem");
    setKeepAwake(false);
    resetKeepAwakeForTests();
    expect(readKeepAwake()).toBe(true);
  });

  it("a passed adapter that refuses holds nothing", () => {
    setKeepAwake(false, throwing);
    expect(readKeepAwake()).toBe(true);
  });

  it("minor 906: a passed storage never reads the device's hold", () => {
    refuse("setItem");
    setKeepAwake(false);
    expect(readKeepAwake(memoryStorageAdapter())).toBe(true);
  });

  describe("minor 1090 — a throwaway instance keeps no listener", () => {
    it("a refused write through a passed adapter starts no storage listener", () => {
      const added = vi.spyOn(window, "addEventListener");
      setKeepAwake(false, throwing);
      expect(added.mock.calls.filter(([type]) => type === "storage")).toHaveLength(0);
    });
  });
});

describe("refactor 2 PR 3b §4.4 — the device's refused write is reported once, named keep-awake", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetKeepAwakeForTests();
    window.localStorage.clear();
  });

  it("one report under device-preference / write, with preference keep-awake", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    setKeepAwake(false);
    setKeepAwake(false);
    expect(observability.reportError.mock.calls).toEqual([
      [expect.any(Error), { source: "device-preference", op: "write", preference: "keep-awake" }],
    ]);
  });
});
