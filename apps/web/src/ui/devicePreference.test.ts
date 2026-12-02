import { describe, expect, it, vi } from "vitest";

import { memoryStorageAdapter, type StorageAdapter } from "../storage/storage";
import { DevicePreference, type PreferenceCodec } from "./devicePreference";

const KEY = "sin:pref:test";
/** Off by default; only "on" is stored (auto-push's shape). */
const onOff: PreferenceCodec<boolean> = { parse: (raw) => raw === "on", format: (on) => (on ? "on" : null) };

/** A memory adapter whose get / set / remove throw on demand. */
function throwingAdapter() {
  const inner = memoryStorageAdapter();
  const fail = { get: false, set: false, remove: false };
  const adapter: StorageAdapter = {
    get: (key) => {
      if (fail.get) throw new Error("get refused");
      return inner.get(key);
    },
    set: (key, value) => {
      if (fail.set) throw new Error("set refused");
      inner.set(key, value);
    },
    remove: (key) => {
      if (fail.remove) throw new Error("remove refused");
      inner.remove(key);
    },
    keys: () => inner.keys(),
  };
  return { adapter, inner, fail };
}

/** Another tab's write, as `watchExternalWrites` hears it. */
function externalWrite(key: string): void {
  window.dispatchEvent(new StorageEvent("storage", { key, storageArea: window.localStorage }));
}

describe("refactor PR 7b — DevicePreference.read", () => {
  it("is the default with nothing stored", () => {
    expect(new DevicePreference(KEY, onOff, memoryStorageAdapter()).read()).toBe(false);
  });

  it("is the stored value", () => {
    expect(new DevicePreference(KEY, onOff, memoryStorageAdapter({ [KEY]: "on" })).read()).toBe(true);
  });

  it("is the default for an unknown value", () => {
    expect(new DevicePreference(KEY, onOff, memoryStorageAdapter({ [KEY]: "maybe" })).read()).toBe(false);
  });

  it("is the default, without throwing, when get throws", () => {
    const { adapter, fail } = throwingAdapter();
    fail.get = true;
    expect(new DevicePreference(KEY, onOff, adapter).read()).toBe(false);
  });
});

describe("refactor PR 7b — DevicePreference.write", () => {
  it("stores the formatted value, and removes the key when format gives null", () => {
    const storage = memoryStorageAdapter();
    const pref = new DevicePreference(KEY, onOff, storage);
    pref.write(true);
    expect(storage.get(KEY)).toBe("on");
    pref.write(false);
    expect(storage.get(KEY)).toBeNull();
  });

  it("holds a refused write: read returns it and storage is untouched", () => {
    const { adapter, inner, fail } = throwingAdapter();
    fail.set = true;
    const pref = new DevicePreference(KEY, onOff, adapter);
    expect(() => pref.write(true)).not.toThrow();
    expect(pref.read()).toBe(true);
    expect(inner.get(KEY)).toBeNull();
  });

  it("clears the hold on a successful write", () => {
    const { adapter, inner, fail } = throwingAdapter();
    fail.set = true;
    const pref = new DevicePreference(KEY, onOff, adapter);
    pref.write(true);
    fail.set = false;
    inner.set(KEY, "on");
    pref.write(false);
    expect(pref.read()).toBe(false);
    inner.set(KEY, "on");
    expect(pref.read()).toBe(true); // read from storage again, not a hold
  });

  it("tells every listener about a write, a refused one included, until it unsubscribes", () => {
    const { adapter, fail } = throwingAdapter();
    const pref = new DevicePreference(KEY, onOff, adapter);
    const listener = vi.fn();
    const unsubscribe = pref.subscribe(listener);
    pref.write(true);
    fail.set = true;
    pref.write(true);
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    pref.write(false);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("refactor PR 7b — instances share nothing (Review Focus 1)", () => {
  it("keeps one instance's hold and listeners away from another's", () => {
    const refused = throwingAdapter();
    refused.fail.set = true;
    const device = new DevicePreference(KEY, onOff, refused.adapter);
    const other = new DevicePreference(KEY, onOff, memoryStorageAdapter());
    const listener = vi.fn();
    device.subscribe(listener);
    device.write(true);
    expect(other.read()).toBe(false);
    other.write(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("refactor PR 7b — another tab's write (Review Focus 2)", () => {
  it("clears the hold and tells the listener", () => {
    const { adapter, fail } = throwingAdapter();
    fail.set = true;
    const pref = new DevicePreference(KEY, onOff, adapter);
    pref.write(true);
    const listener = vi.fn();
    const unsubscribe = pref.subscribe(listener);
    externalWrite(KEY);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(pref.read()).toBe(false);
    unsubscribe();
    externalWrite(KEY);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("ignores another key", () => {
    const pref = new DevicePreference(KEY, onOff, memoryStorageAdapter());
    const listener = vi.fn();
    pref.subscribe(listener);
    externalWrite("sin:pref:other");
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("refactor PR 7b — DevicePreference.resetForTests", () => {
  it("clears the hold", () => {
    const { adapter, fail } = throwingAdapter();
    fail.set = true;
    const pref = new DevicePreference(KEY, onOff, adapter);
    pref.write(true);
    pref.resetForTests();
    expect(pref.read()).toBe(false);
  });
});
