import { afterEach, describe, expect, it, vi } from "vitest";

import { SESSION_ENDED_KEY } from "../storage/clearUserData";
import { memoryStorageAdapter, resetUserDataWritesForTests, type StorageAdapter } from "../storage/storage";
import { setTabsForTests, type Tabs } from "../storage/tabs";
import { fakeTabBus, immediateTabLocks } from "../test/tabFakes";
import { logoutAndClear, receiveSignOut } from "./logout";

afterEach(() => resetUserDataWritesForTests());

/** A tab whose `sin:session` posts and storage writes land in one ordered log, and a second tab that listens. */
function rig() {
  const bus = fakeTabBus();
  const sender = bus.tab(immediateTabLocks(), "A");
  const listener = bus.tab(immediateTabLocks(), "B");
  const log: string[] = [];
  const heard: unknown[] = [];
  listener.tabs.channel("sin:session").subscribe((m) => heard.push(m));
  const tabs: Tabs = {
    ...sender.tabs,
    channel: (name) => {
      const channel = sender.tabs.channel(name);
      return { ...channel, post: (m) => (log.push(`post ${name} ${JSON.stringify(m)}`), channel.post(m)) };
    },
  };
  setTabsForTests(tabs);
  const memory = memoryStorageAdapter({ "sin:workout:drafts": "{}", "sin:pref:theme": "dark" });
  const storage: StorageAdapter = {
    ...memory,
    set: (key, value) => (log.push(`set ${key}=${value}`), memory.set(key, value)),
    remove: (key) => (log.push(`remove ${key}`), memory.remove(key)),
  };
  const auth0Logout = vi.fn(() => {
    log.push("auth0 logout");
    return Promise.resolve();
  });
  return { log, heard, storage, memory, auth0Logout };
}

describe("06.6 AC24 — a deliberate or account-deleted sign-out signs out every tab", () => {
  it.each([
    ["deliberate", { kind: "deliberate", userId: "u1" } as const],
    ["no mode (account deleted)", undefined],
  ])("%s: the marker, then signed-out on sin:session, then the clear, then Auth0", async (_name, mode) => {
    const { log, heard, storage, memory, auth0Logout } = rig();
    logoutAndClear(auth0Logout, storage, mode);
    expect(log.slice(0, 3)).toEqual([`set ${SESSION_ENDED_KEY}=1`, 'post sin:session {"type":"signed-out"}', "remove sin:workout:drafts"]);
    expect(log.at(-1)).toBe("auth0 logout");
    expect(memory.get(SESSION_ENDED_KEY)).toBe("1");
    expect(memory.get("sin:pref:theme")).toBe("dark");
    await Promise.resolve();
    expect(heard).toEqual([{ type: "signed-out" }]);
  });

  it("forced: posts nothing and sets no marker", async () => {
    const { log, heard, storage, memory, auth0Logout } = rig();
    logoutAndClear(auth0Logout, storage, { kind: "forced" });
    expect(log.filter((l) => l.startsWith("post") || l.includes(SESSION_ENDED_KEY))).toEqual([]);
    expect(memory.get(SESSION_ENDED_KEY)).toBeNull();
    await Promise.resolve();
    expect(heard).toEqual([]);
  });

  it("the receiving tab blocks its writes and clears only Auth0's memory: no redirect, no storage cleared", () => {
    const logout = vi.fn(() => Promise.resolve());
    receiveSignOut(logout);
    expect(logout).toHaveBeenCalledTimes(1);
    expect(logout).toHaveBeenCalledWith({ openUrl: false });
  });
});
