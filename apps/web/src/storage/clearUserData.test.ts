import { describe, expect, it, vi } from "vitest";

import { clearUserData, isUserDataKey } from "./clearUserData";
import { memoryStorageAdapter, type StorageAdapter } from "./storage";

describe("AC20 — clearUserData removes every user-scoped key", () => {
  it("removes sin:catalog:* and sin:recents:* for every user and nothing else", () => {
    const storage = memoryStorageAdapter({
      "sin:catalog:v1:user-a": "{}",
      "sin:recents:v1:user-a": "{}",
      "sin:catalog:v1:user-b": "{}",
      "sin:recents:v0:user-b": "{}",
      // Spec 20.0 AC2: the Hevy key.
      "sin:hevy:key:user-a": "{}",
      theme: "dark",
      "sin:other": "keep",
    });

    clearUserData(storage);

    expect(storage.keys().sort()).toEqual(["sin:other", "theme"]);
  });

  it("never throws when the adapter throws", () => {
    const throwing: StorageAdapter = {
      get: () => {
        throw new Error("denied");
      },
      set: () => {
        throw new Error("denied");
      },
      remove: () => {
        throw new Error("denied");
      },
      keys: () => {
        throw new Error("denied");
      },
    };

    expect(() => clearUserData(throwing)).not.toThrow();
  });

  it("isUserDataKey matches only the listed prefixes", () => {
    expect(isUserDataKey("sin:catalog:v1:u")).toBe(true);
    expect(isUserDataKey("sin:recents:v1:u")).toBe(true);
    expect(isUserDataKey("sin:other")).toBe(false);
    expect(isUserDataKey("catalog")).toBe(false);
  });
});

describe("refactor 2 PR 3b §4.4 — clearUserData hands a failure to onFailed", () => {
  it("a keys() that throws: onFailed gets the error, and it still returns normally", () => {
    const error = new Error("keys refused");
    const storage = { ...memoryStorageAdapter(), keys: () => {
      throw error;
    } };
    const onFailed = vi.fn();
    expect(() => clearUserData(storage, { onFailed })).not.toThrow();
    expect(onFailed.mock.calls).toEqual([[error]]);
  });

  it("a remove that throws: onFailed gets the error", () => {
    const error = new Error("remove refused");
    const inner = memoryStorageAdapter({ "sin:workout:drafts": "{}" });
    const storage = { ...inner, keys: () => inner.keys(), remove: () => {
      throw error;
    } };
    const onFailed = vi.fn();
    clearUserData(storage, { onFailed });
    expect(onFailed.mock.calls).toEqual([[error]]);
  });

  it("nothing failing: onFailed is not called", () => {
    const onFailed = vi.fn();
    clearUserData(memoryStorageAdapter({ "sin:workout:drafts": "{}" }), { onFailed });
    expect(onFailed).not.toHaveBeenCalled();
  });
});

describe("refactor 2 PR 3b-2 review — an onFailed that throws", () => {
  it("is swallowed: clearUserData still returns normally (the logout path must complete)", () => {
    const storage = { ...memoryStorageAdapter(), keys: () => {
      throw new Error("keys refused");
    } };
    expect(() =>
      clearUserData(storage, {
        onFailed: () => {
          throw new Error("reporter broke");
        },
      }),
    ).not.toThrow();
  });
});
