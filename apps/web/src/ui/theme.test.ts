import { afterEach, describe, expect, it, vi } from "vitest";

import { clearUserData, isUserDataKey } from "../storage/clearUserData";
import { memoryStorageAdapter, type StorageAdapter } from "../storage/storage";
import { observability } from "../test/observabilityStub";
import {
  applyStoredTheme,
  followThemeAcrossTabs,
  readThemePreference,
  resetThemeForTests,
  setThemePreference,
  THEME_KEY,
} from "./theme";

const html = () => document.documentElement;

afterEach(() => {
  delete html().dataset.theme;
});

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

describe("AC22 — choosing applies and persists", () => {
  it.each(["light", "dark"] as const)("%s sets data-theme on <html> and stores the choice", (pref) => {
    const storage = memoryStorageAdapter();
    setThemePreference(pref, storage);
    expect(html().dataset.theme).toBe(pref);
    expect(storage.get(THEME_KEY)).toBe(pref);
  });

  it("System removes the attribute and the key", () => {
    const storage = memoryStorageAdapter({ [THEME_KEY]: "dark" });
    html().dataset.theme = "dark";
    setThemePreference("system", storage);
    expect(html().dataset.theme).toBeUndefined();
    expect(storage.get(THEME_KEY)).toBeNull();
  });

  it("a fresh applyStoredTheme re-applies the stored choice", () => {
    const storage = memoryStorageAdapter({ [THEME_KEY]: "light" });
    applyStoredTheme(storage);
    expect(html().dataset.theme).toBe("light");
  });

  it("still applies when the write fails", () => {
    expect(() => setThemePreference("dark", throwing)).not.toThrow();
    expect(html().dataset.theme).toBe("dark");
  });
});

describe("AC23 — the stored value is read defensively", () => {
  it.each(["purple", "", "DARK", "<b>x</b>"])("ignores %j (System)", (value) => {
    applyStoredTheme(memoryStorageAdapter({ [THEME_KEY]: value }));
    expect(html().dataset.theme).toBeUndefined();
  });

  it("falls back to System when storage throws", () => {
    expect(() => applyStoredTheme(throwing)).not.toThrow();
    expect(readThemePreference(throwing)).toBe("system");
    expect(html().dataset.theme).toBeUndefined();
  });
});

describe("AC24 — a device preference survives logout", () => {
  it("is not user data, so clearUserData leaves it", () => {
    expect(isUserDataKey(THEME_KEY)).toBe(false);
    const storage = memoryStorageAdapter({ [THEME_KEY]: "dark", "sin:workout:drafts": "{}" });
    clearUserData(storage);
    expect(storage.get(THEME_KEY)).toBe("dark");
    expect(storage.get("sin:workout:drafts")).toBeNull();
  });
});

describe("AC5 — the browser bar follows a forced theme", () => {
  function addMetas() {
    const light = document.createElement("meta");
    light.name = "theme-color";
    light.media = "(prefers-color-scheme: light)";
    light.content = "#f3f1ec";
    const dark = document.createElement("meta");
    dark.name = "theme-color";
    dark.media = "(prefers-color-scheme:dark)"; // spacing must not matter
    dark.content = "#1c1a17";
    document.head.append(light, dark);
    return [light, dark] as const;
  }

  it("copies the forced theme's ground into both tags, and System restores them", () => {
    const [light, dark] = addMetas();
    const storage = memoryStorageAdapter();

    setThemePreference("dark", storage);
    expect([light.content, dark.content]).toEqual(["#1c1a17", "#1c1a17"]);

    setThemePreference("light", storage);
    expect([light.content, dark.content]).toEqual(["#f3f1ec", "#f3f1ec"]);

    setThemePreference("system", storage);
    expect([light.content, dark.content]).toEqual(["#f3f1ec", "#1c1a17"]);
    light.remove();
    dark.remove();
  });
});

describe("17.0 AC23 — a choice the device's storage refuses holds for this page view", () => {
  const refuseWrites = () =>
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });

  afterEach(() => {
    vi.restoreAllMocks();
    resetThemeForTests();
    window.localStorage.clear();
  });

  it("the page and the setting both show the refused choice", () => {
    refuseWrites();
    setThemePreference("dark");
    expect(window.localStorage.getItem(THEME_KEY)).toBeNull();
    expect(html().dataset.theme).toBe("dark");
    expect(readThemePreference()).toBe("dark");
  });

  it("a later successful write clears the hold", () => {
    refuseWrites();
    setThemePreference("dark");
    vi.restoreAllMocks();
    setThemePreference("light");
    expect(window.localStorage.getItem(THEME_KEY)).toBe("light");
    expect(readThemePreference()).toBe("light");
  });

  it("a passed adapter is never overridden, so boot still reads what is stored", () => {
    refuseWrites();
    setThemePreference("dark");
    expect(readThemePreference(memoryStorageAdapter({ [THEME_KEY]: "light" }))).toBe("light");
    delete html().dataset.theme;
    applyStoredTheme(memoryStorageAdapter());
    expect(html().dataset.theme).toBeUndefined();
  });

  it("the test reset forgets a held choice", () => {
    refuseWrites();
    setThemePreference("dark");
    resetThemeForTests();
    expect(readThemePreference()).toBe("system");
  });
});

describe("minor 1088 — the theme follows another tab", () => {
  let stop = () => {};
  const refuseWrites = () =>
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
  /** Another tab's write to the theme, as the browser reports it. */
  const otherTabWrote = () => window.dispatchEvent(new StorageEvent("storage", { key: THEME_KEY, storageArea: window.localStorage }));

  afterEach(() => {
    stop();
    stop = () => {};
    vi.restoreAllMocks();
    resetThemeForTests();
    window.localStorage.clear();
  });

  it("a held Dark gives way to another tab's System, on the page too", () => {
    stop = followThemeAcrossTabs();
    refuseWrites();
    setThemePreference("dark");
    vi.restoreAllMocks();

    window.localStorage.removeItem(THEME_KEY);
    otherTabWrote();

    expect(html().dataset.theme).toBeUndefined();
    expect(readThemePreference()).toBe("system");
  });

  it("Review Focus 5: a follower started after the reset still follows, and an old stop is harmless", () => {
    const old = followThemeAcrossTabs();
    resetThemeForTests();
    expect(() => old()).not.toThrow();
    stop = followThemeAcrossTabs();

    window.localStorage.setItem(THEME_KEY, "dark");
    otherTabWrote();

    expect(html().dataset.theme).toBe("dark");
  });

  it("with nothing held, another tab's Dark applies right away", () => {
    stop = followThemeAcrossTabs();

    window.localStorage.setItem(THEME_KEY, "dark");
    otherTabWrote();

    expect(html().dataset.theme).toBe("dark");
  });

  it("Review Focus 3: this tab's refused choice stays on the page while following, and a stopped follow hears nothing", () => {
    stop = followThemeAcrossTabs();
    refuseWrites();
    setThemePreference("dark");
    expect(html().dataset.theme).toBe("dark");
    vi.restoreAllMocks();

    stop();
    stop = () => {};
    resetThemeForTests();
    window.localStorage.setItem(THEME_KEY, "light");
    otherTabWrote();

    expect(html().dataset.theme).toBe("dark");
  });
});

describe("refactor 2 PR 3b §4.4 — the device's refusal is reported once a page load", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetThemeForTests();
    window.localStorage.clear();
  });

  it("a refused write is reported once under device-preference, with the preference's name", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    setThemePreference("dark");
    setThemePreference("light");
    expect(observability.reportError.mock.calls).toEqual([
      [expect.any(Error), { source: "device-preference", op: "write", preference: "theme" }],
    ]);
  });

  it("a passed adapter's refusal is not reported (it is never the device's own)", () => {
    expect(readThemePreference(throwing)).toBe("system");
    expect(observability.reportError).not.toHaveBeenCalled();
  });
});
