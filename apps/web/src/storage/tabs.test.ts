import { afterEach, describe, expect, it, vi } from "vitest";

import { fakeTabBus, queuedTabLocks } from "../test/tabFakes";
import { defaultTabs, setTabsForTests, tabsAvailable } from "./tabs";

describe("06.6 AC29 — the tab seams", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setTabsForTests(undefined);
  });

  it("uses the browser's locks and channels when both exist", async () => {
    const request = vi.fn((_name: string, _options: unknown, cb: () => Promise<void>) => cb());
    vi.stubGlobal("navigator", { ...navigator, locks: { request } });
    class FakeChannel {
      static made: string[] = [];
      constructor(name: string) {
        FakeChannel.made.push(name);
      }
      postMessage() {}
      addEventListener() {}
      removeEventListener() {}
      close() {}
    }
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    setTabsForTests(undefined);

    expect(tabsAvailable()).toBe(true);
    const tabs = defaultTabs()!;
    const cb = vi.fn();
    await tabs.locks.request("sin:outbox-write:u1", { steal: true }, cb);
    expect(request).toHaveBeenCalledWith("sin:outbox-write:u1", { mode: "exclusive", steal: true }, expect.any(Function));
    expect(cb).toHaveBeenCalledTimes(1);
    // One channel per name per tab.
    expect(tabs.channel("sin:workouts:u1")).toBe(tabs.channel("sin:workouts:u1"));
    expect(FakeChannel.made).toEqual(["sin:workouts:u1"]);
  });

  it("is null when either API is missing", () => {
    vi.stubGlobal("navigator", { ...navigator, locks: undefined });
    vi.stubGlobal("BroadcastChannel", class {});
    setTabsForTests(undefined);
    expect(tabsAvailable()).toBe(false);
    expect(defaultTabs()).toBeNull();
  });

  it("returns what a test installed", () => {
    setTabsForTests(null);
    expect(defaultTabs()).toBeNull();
  });
});

describe("06.6 — the fakes behave like the browser's", () => {
  it("queued locks grant in request order, and a steal rejects the holder", async () => {
    const locks = queuedTabLocks();
    const order: string[] = [];
    let releaseA!: () => void;
    const a = locks.forTab("A").request("l", {}, () => new Promise<void>((r) => (releaseA = () => r())));
    const b = locks.forTab("B").request("l", {}, () => {
      order.push("B");
    });
    expect(locks.pending("l")).toBe(2);
    locks.grantNext("l");
    expect(locks.holder("l")).toBe("A");
    const c = locks.forTab("C").request("l", { steal: true }, () => {
      order.push("C");
    });
    await expect(a).rejects.toMatchObject({ name: "AbortError" });
    await c;
    releaseA();
    locks.grantNext("l");
    await b;
    expect(order).toEqual(["C", "B"]);
  });

  it("a post reaches the other tabs, cloned, never its own", async () => {
    const bus = fakeTabBus();
    const locks = queuedTabLocks();
    const a = bus.tab(locks.forTab("A"), "A");
    const b = bus.tab(locks.forTab("B"), "B");
    const heardA = vi.fn();
    const heardB = vi.fn();
    a.tabs.channel("c").subscribe(heardA);
    b.tabs.channel("c").subscribe(heardB);
    const message = { type: "x", n: 1 };
    a.tabs.channel("c").post(message);
    await Promise.resolve();
    expect(heardA).not.toHaveBeenCalled();
    expect(heardB).toHaveBeenCalledWith(message);
    expect(heardB.mock.calls[0]![0]).not.toBe(message);
  });
});
