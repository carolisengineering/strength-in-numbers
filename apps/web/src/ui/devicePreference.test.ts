import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { memoryStorageAdapter, watchExternalWrites, type StorageAdapter } from "../storage/storage";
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

/** The `"storage"` listeners the window gained and lost since `storageListeners()` was called. */
function storageListeners() {
  const added = vi.spyOn(window, "addEventListener");
  const removed = vi.spyOn(window, "removeEventListener");
  const of = (spy: typeof added | typeof removed) => spy.mock.calls.filter(([type]) => type === "storage").length;
  return { live: () => of(added) - of(removed), added: () => of(added) };
}

// Minor 904: every test leaves no storage listener behind (its subscriptions and hold watchers stopped); the guard's own
// test is "minor 904 — every test leaves no storage listener behind" below (minor 1139).
let listeners: ReturnType<typeof storageListeners>;
beforeEach(() => {
  listeners = storageListeners();
});
afterEach(() => {
  try {
    expect(listeners.live()).toBe(0);
  } finally {
    vi.restoreAllMocks();
  }
});

describe("minor 904 — every test leaves no storage listener behind", () => {
  it("minor 904: the guard counts a live subscription, and none once it's stopped", () => {
    const pref = new DevicePreference(KEY, onOff, memoryStorageAdapter(), watchExternalWrites);
    const unsubscribe = pref.subscribe(() => {});
    expect(listeners.live()).toBe(1); // the leak the afterEach would fail on
    unsubscribe();
    expect(listeners.live()).toBe(0);
  });
});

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
    pref.resetForTests();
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
    const unsubscribe = device.subscribe(listener);
    device.write(true);
    expect(other.read()).toBe(false);
    other.write(true);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    device.resetForTests();
  });
});

describe("refactor PR 7b — another tab's write (Review Focus 2)", () => {
  it("clears the hold and tells the listener", () => {
    const { adapter, fail } = throwingAdapter();
    fail.set = true;
    const pref = new DevicePreference(KEY, onOff, adapter, watchExternalWrites);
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
    const pref = new DevicePreference(KEY, onOff, memoryStorageAdapter(), watchExternalWrites);
    const listener = vi.fn();
    const unsubscribe = pref.subscribe(listener);
    externalWrite("sin:pref:other");
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });
});

describe("#443 — a held value hears another tab with nothing subscribed", () => {
  it("another tab's write drops the hold, with no subscriber", () => {
    const { adapter, fail } = throwingAdapter();
    fail.set = true;
    const pref = new DevicePreference(KEY, onOff, adapter, watchExternalWrites);
    pref.write(true);
    expect(pref.read()).toBe(true);

    externalWrite(KEY);

    expect(pref.read()).toBe(false);
  });

  it("a storage clear (key null) drops the hold too", () => {
    const { adapter, fail } = throwingAdapter();
    fail.set = true;
    const pref = new DevicePreference(KEY, onOff, adapter, watchExternalWrites);
    pref.write(true);

    window.dispatchEvent(new StorageEvent("storage", { key: null, storageArea: window.localStorage }));

    expect(pref.read()).toBe(false);
  });

  it("watches only while holding: one listener for two refusals, none after a successful write, the other tab's write or resetForTests", () => {
    const { adapter, fail } = throwingAdapter();
    const pref = new DevicePreference(KEY, onOff, adapter, watchExternalWrites);
    expect(listeners.added()).toBe(0);

    fail.set = true;
    pref.write(true);
    pref.write(true);
    expect(listeners.added()).toBe(1);
    expect(listeners.live()).toBe(1);
    fail.set = false;
    pref.write(false);
    expect(listeners.live()).toBe(0);

    fail.set = true;
    pref.write(true);
    expect(listeners.live()).toBe(1);
    externalWrite(KEY);
    expect(listeners.live()).toBe(0);

    pref.write(true);
    expect(listeners.live()).toBe(1);
    pref.resetForTests();
    expect(listeners.live()).toBe(0);
  });

  it("a subscriber hears another tab's write once, and the hold drops", () => {
    const { adapter, fail } = throwingAdapter();
    fail.set = true;
    const pref = new DevicePreference(KEY, onOff, adapter, watchExternalWrites);
    pref.write(true);
    const listener = vi.fn();
    const unsubscribe = pref.subscribe(listener);

    externalWrite(KEY);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(pref.read()).toBe(false);
    unsubscribe();
  });

  it("…and the same when it subscribed before the refused write", () => {
    const { adapter, fail } = throwingAdapter();
    const pref = new DevicePreference(KEY, onOff, adapter, watchExternalWrites);
    const listener = vi.fn();
    const unsubscribe = pref.subscribe(listener);
    fail.set = true;
    pref.write(true);
    listener.mockClear();

    externalWrite(KEY);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(pref.read()).toBe(false);
    unsubscribe();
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

describe("minor 901 — an instance on a passed adapter hears no other tab", () => {
  it("subscribes, but another tab's write doesn't call its listener", () => {
    const pref = new DevicePreference(KEY, onOff, memoryStorageAdapter());
    const listener = vi.fn();
    const unsubscribe = pref.subscribe(listener);
    externalWrite(KEY);
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("a refused write starts no storage listener", () => {
    const { adapter, fail } = throwingAdapter();
    fail.set = true;
    const pref = new DevicePreference(KEY, onOff, adapter);
    pref.write(true);
    expect(listeners.added()).toBe(0);
    pref.resetForTests();
  });

  it("a passed watch serves both subscribe and the hold", () => {
    const stop = vi.fn();
    const watch = vi.fn(() => stop);
    const { adapter, fail } = throwingAdapter();
    const pref = new DevicePreference(KEY, onOff, adapter, watch);
    const unsubscribe = pref.subscribe(() => {});
    fail.set = true;
    pref.write(true);
    expect(watch).toHaveBeenCalledTimes(2);
    expect(watch).toHaveBeenNthCalledWith(1, KEY, expect.any(Function));
    expect(watch).toHaveBeenNthCalledWith(2, KEY, expect.any(Function));
    unsubscribe();
    pref.resetForTests();
    expect(stop).toHaveBeenCalledTimes(2);
  });
});

describe("minor 1089 — a refused write in a subscriber's callback keeps its hold", () => {
  it("the listener's hold outlives the event, and another tab's next write drops it", () => {
    const { adapter, fail } = throwingAdapter();
    fail.set = true;
    const pref = new DevicePreference(KEY, onOff, adapter, watchExternalWrites);
    let armed = false;
    // Subscribed first, so its watcher runs before the hold watcher.
    const unsubscribe = pref.subscribe(() => {
      if (armed) {
        armed = false;
        pref.write(true);
      }
    });
    pref.write(true);
    armed = true;

    externalWrite(KEY);
    expect(pref.read()).toBe(true);

    // Review Focus 2: the new hold is still watched. Minor 1138: with nothing subscribed, only the hold's own watcher can
    // drop it.
    unsubscribe();
    externalWrite(KEY);
    expect(pref.read()).toBe(false);

    pref.resetForTests();
  });
});

describe("minor 1136 — subscribers share one watcher", () => {
  it("minor 1136: two subscribers, the first makes a refused write in its listener during another tab's write; the hold stays", () => {
    const { adapter, fail } = throwingAdapter();
    fail.set = true;
    const pref = new DevicePreference(KEY, onOff, adapter, watchExternalWrites);
    let armed = false;
    const first = pref.subscribe(() => {
      if (armed) {
        armed = false;
        pref.write(true);
      }
    });
    const second = vi.fn();
    const stopSecond = pref.subscribe(second);
    pref.write(true);
    second.mockClear();
    armed = true;

    externalWrite(KEY);

    expect(pref.read()).toBe(true);
    expect(second).toHaveBeenCalledTimes(2); // the first listener's write, then the event itself
    first();
    stopSecond();
    pref.resetForTests();
  });

  it("minor 1136: two subscribers add one storage listener, and it stops with the last", () => {
    const pref = new DevicePreference(KEY, onOff, memoryStorageAdapter(), watchExternalWrites);
    const a = pref.subscribe(() => {});
    const b = pref.subscribe(() => {});
    expect(listeners.added()).toBe(1);
    a();
    expect(listeners.live()).toBe(1);
    b();
    expect(listeners.live()).toBe(0);
  });

  it("Review Focus 3: a listener the first one unsubscribes in the event isn't called", () => {
    const pref = new DevicePreference(KEY, onOff, memoryStorageAdapter(), watchExternalWrites);
    let stopSecond = () => {};
    const first = pref.subscribe(() => stopSecond());
    const second = vi.fn();
    stopSecond = pref.subscribe(second);

    externalWrite(KEY);

    expect(second).not.toHaveBeenCalled();
    first();
  });
});

describe("refactor 2 PR 3b §4.4 — a refused storage is said once per instance per op", () => {
  it("onRefused('read') once when get throws, however many reads follow; the value is the default as before", () => {
    const { adapter, fail } = throwingAdapter();
    fail.get = true;
    const onRefused = vi.fn();
    const pref = new DevicePreference(KEY, onOff, adapter, undefined, { onRefused });
    expect(pref.read()).toBe(false);
    expect(pref.read()).toBe(false);
    expect(pref.read()).toBe(false);
    expect(onRefused.mock.calls).toEqual([["read"]]);
  });

  it("onRefused('write') once when set throws; the value is held as before", () => {
    const { adapter, fail } = throwingAdapter();
    fail.set = true;
    const onRefused = vi.fn();
    const pref = new DevicePreference(KEY, onOff, adapter, undefined, { onRefused });
    pref.write(true);
    pref.write(true);
    expect(pref.read()).toBe(true);
    expect(onRefused.mock.calls).toEqual([["write"]]);
  });

  it("a codec that throws on what was read is not a refused storage", () => {
    const onRefused = vi.fn();
    const odd: PreferenceCodec<boolean> = {
      parse: (raw) => {
        if (raw !== null) throw new Error("odd");
        return false;
      },
      format: (on) => (on ? "on" : null),
    };
    const pref = new DevicePreference(KEY, odd, memoryStorageAdapter({ [KEY]: "x" }), undefined, { onRefused });
    expect(pref.read()).toBe(false);
    expect(onRefused).not.toHaveBeenCalled();
  });
});

describe("refactor 2 PR 3b-2 review — a refusal nobody heard is told again", () => {
  it("onRefused returning false (no sender yet) leaves the op untold; the next refusal tells it again, once", () => {
    const { adapter, fail } = throwingAdapter();
    fail.get = true;
    const heard = [false, true];
    const onRefused = vi.fn(() => heard.shift());
    const pref = new DevicePreference(KEY, onOff, adapter, undefined, { onRefused });
    pref.read();
    pref.read();
    pref.read();
    expect(onRefused.mock.calls).toEqual([["read"], ["read"]]);
  });
});

describe("refactor 2 PR 3b-2 review — a codec's throw and a reporter's throw", () => {
  it("a format that throws holds the value and is not a refused storage", () => {
    const onRefused = vi.fn();
    const odd: PreferenceCodec<boolean> = {
      parse: (raw) => raw === "on",
      format: () => {
        throw new Error("odd");
      },
    };
    const pref = new DevicePreference(KEY, odd, memoryStorageAdapter(), undefined, { onRefused });
    pref.write(true);
    expect(pref.read()).toBe(true);
    expect(onRefused).not.toHaveBeenCalled();
  });

  it("an onRefused that throws: the value is still held and every listener still hears the write", () => {
    const { adapter, fail } = throwingAdapter();
    fail.set = true;
    const pref = new DevicePreference(KEY, onOff, adapter, undefined, {
      onRefused: () => {
        throw new Error("reporter broke");
      },
    });
    const listener = vi.fn();
    const stop = pref.subscribe(listener);
    expect(() => pref.write(true)).not.toThrow();
    expect(pref.read()).toBe(true);
    expect(listener).toHaveBeenCalledOnce();
    stop();
  });
});

describe("minor 1216 — a throwing listener doesn't silence the others", () => {
  const throws = (message: string) => () => {
    throw new Error(message);
  };
  /** Two listeners that throw, then one that counts. */
  function subscribeThree(pref: DevicePreference<boolean>) {
    const last = vi.fn();
    const stops = [pref.subscribe(throws("one")), pref.subscribe(throws("two")), pref.subscribe(last)];
    return { last, stop: () => stops.forEach((each) => each()) };
  }

  it("minor 1216: this tab's write: every listener hears it, then the first error comes out", () => {
    const pref = new DevicePreference(KEY, onOff, memoryStorageAdapter(), watchExternalWrites);
    const { last, stop } = subscribeThree(pref);
    expect(() => pref.write(true)).toThrow("one");
    expect(last).toHaveBeenCalledOnce();
    expect(pref.read()).toBe(true);
    stop();
  });

  it("minor 1216: another tab's write: the same", () => {
    let otherTab!: () => void;
    const pref = new DevicePreference(KEY, onOff, memoryStorageAdapter(), (_key, onWrite) => {
      otherTab = onWrite;
      return () => {};
    });
    const { last, stop } = subscribeThree(pref);
    expect(() => otherTab()).toThrow("one");
    expect(last).toHaveBeenCalledOnce();
    stop();
  });

  it("Review focus 5: a refused write is held and told to onRefused before a listener's error comes out", () => {
    const { adapter, fail } = throwingAdapter();
    fail.set = true;
    const onRefused = vi.fn();
    const pref = new DevicePreference(KEY, onOff, adapter, watchExternalWrites, { onRefused });
    const stop = pref.subscribe(throws("one"));
    expect(() => pref.write(true)).toThrow("one");
    expect(pref.read()).toBe(true);
    expect(onRefused.mock.calls).toEqual([["write"]]);
    stop();
    pref.resetForTests();
  });
});

describe("minor 1218 — one function subscribed twice", () => {
  it("minor 1218: each subscription counts, and ending one leaves the other", () => {
    const pref = new DevicePreference(KEY, onOff, memoryStorageAdapter(), watchExternalWrites);
    const listener = vi.fn();
    const first = pref.subscribe(listener);
    const second = pref.subscribe(listener);
    pref.write(true);
    expect(listener).toHaveBeenCalledTimes(2);

    first();
    first();
    listener.mockClear();
    externalWrite(KEY);
    expect(listener).toHaveBeenCalledOnce();

    second();
    expect(listeners.live()).toBe(0);
  });
});
