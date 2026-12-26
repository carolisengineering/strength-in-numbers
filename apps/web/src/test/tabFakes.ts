import type { StorageAdapter } from "../storage/storage";
import type { TabChannel, TabLocks, Tabs } from "../storage/tabs";

/**
 * Spec 06.6 test fakes for `storage/tabs.ts`. A lock manager is shared by every tab of a test (one per origin, as in a
 * browser); each tab asks through `forTab(label)`. `fakeTabBus` joins tabs' channels and stands in for `storage` events.
 */

type Grant = "sync" | "microtask" | "manual";

interface Request {
  label: string;
  name: string;
  cb: () => void | Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
  stolen: boolean;
}

export interface FakeLockManager {
  forTab(label: string): TabLocks;
  /** Grant the oldest waiting request for `name` (or for any free lock with one waiting). Manual managers only need it. */
  grantNext(name?: string): void;
  pending(name: string): number;
  holder(name: string): string | null;
}

function abortError(): Error {
  const error = new Error("The lock was stolen");
  error.name = "AbortError";
  return error;
}

function createLocks(mode: Grant): FakeLockManager {
  const holders = new Map<string, Request>();
  const queues = new Map<string, Request[]>();
  const queueOf = (name: string) => {
    let q = queues.get(name);
    if (!q) queues.set(name, (q = []));
    return q;
  };

  function release(req: Request): void {
    if (holders.get(req.name) !== req) return;
    holders.delete(req.name);
    maybeGrant(req.name);
  }

  function grant(req: Request): void {
    holders.set(req.name, req);
    let result: void | Promise<void>;
    try {
      result = req.cb();
    } catch (error) {
      if (!req.stolen) {
        release(req);
        req.reject(error);
      }
      return;
    }
    if (result === undefined || typeof (result as Promise<void>).then !== "function") {
      if (!req.stolen) {
        release(req);
        req.resolve();
      }
      return;
    }
    (result as Promise<void>).then(
      () => {
        if (req.stolen) return;
        release(req);
        req.resolve();
      },
      (error: unknown) => {
        if (req.stolen) return;
        release(req);
        req.reject(error);
      },
    );
  }

  function grantFirst(name: string): void {
    if (holders.has(name)) return;
    const next = queueOf(name).shift();
    if (next) grant(next);
  }

  function maybeGrant(name: string): void {
    if (holders.has(name) || queueOf(name).length === 0) return;
    if (mode === "sync") grantFirst(name);
    else if (mode === "microtask") queueMicrotask(() => grantFirst(name));
  }

  return {
    forTab: (label) => ({
      request: (name, options, cb) =>
        new Promise<void>((resolve, reject) => {
          const req: Request = { label, name, cb, resolve, reject, stolen: false };
          if (options.steal) {
            const held = holders.get(name);
            if (held) {
              held.stolen = true;
              holders.delete(name);
              held.reject(abortError());
            }
            grant(req);
            return;
          }
          queueOf(name).push(req);
          maybeGrant(name);
        }),
    }),
    grantNext: (name) => {
      if (name !== undefined) return grantFirst(name);
      for (const [n, q] of queues) {
        if (q.length > 0 && !holders.has(n)) return grantFirst(n);
      }
    },
    pending: (name) => queueOf(name).length,
    holder: (name) => holders.get(name)?.label ?? null,
  };
}

/** One tab, no contention: a free lock is granted inside `request`, so a write is stored before the call returns. */
export function immediateTabLocks(): TabLocks {
  return createLocks("sync").forTab("this tab");
}

/** Grants in request order: by hand (`grantNext`), or with `autoGrant` on the next microtask. Honors `steal`. */
export function queuedTabLocks(options: { autoGrant?: boolean } = {}): FakeLockManager {
  return createLocks(options.autoGrant ? "microtask" : "manual");
}

export interface FakeTab {
  label: string;
  tabs: Tabs;
  /** The `storage` events this tab hears: another tab's write to `key` (or a write through another tab's `storage`). */
  externalWrites: (key: string, fn: () => void) => () => void;
  /** `shared` seen through this tab: every set or remove is announced to the other tabs, as a browser's `storage` event. */
  storage(shared: StorageAdapter): StorageAdapter;
  /** Stop hearing anything (the tab closed). */
  close(): void;
}

export interface FakeTabBus {
  tab(locks: TabLocks, label?: string): FakeTab;
  /** Tell every tab but `from` that `key` changed. */
  announceWrite(from: FakeTab | null, key: string): void;
}

/** Channels and `storage` events between fake tabs. A post is cloned and delivered on a microtask, never to its own tab. */
export function fakeTabBus(): FakeTabBus {
  interface Member {
    tab: FakeTab;
    channels: Map<string, { subs: Set<(m: unknown) => void>; closed: boolean }>;
    writes: Map<string, Set<() => void>>;
    closed: boolean;
  }
  const members: Member[] = [];
  let count = 0;

  function announce(from: Member | null, key: string): void {
    for (const m of members) {
      if (m === from || m.closed) continue;
      for (const fn of [...(m.writes.get(key) ?? [])]) fn();
    }
  }

  const bus: FakeTabBus = {
    tab: (locks, label) => {
      count += 1;
      const member: Member = { tab: undefined as unknown as FakeTab, channels: new Map(), writes: new Map(), closed: false };
      const channelOf = (name: string) => {
        let c = member.channels.get(name);
        if (!c) member.channels.set(name, (c = { subs: new Set(), closed: false }));
        return c;
      };
      const tabs: Tabs = {
        locks,
        channel: (name): TabChannel => {
          const own = channelOf(name);
          own.closed = false;
          return {
            post: (message) => {
              if (own.closed || member.closed) return;
              const copy = structuredClone(message);
              for (const other of members) {
                if (other === member || other.closed) continue;
                const theirs = other.channels.get(name);
                if (!theirs || theirs.closed) continue;
                queueMicrotask(() => {
                  if (theirs.closed || other.closed) return;
                  for (const fn of [...theirs.subs]) fn(copy);
                });
              }
            },
            subscribe: (fn) => {
              own.subs.add(fn);
              return () => own.subs.delete(fn);
            },
            close: () => {
              own.closed = true;
              own.subs.clear();
            },
          };
        },
      };
      const tab: FakeTab = {
        label: label ?? `tab ${count}`,
        tabs,
        externalWrites: (key, fn) => {
          let set = member.writes.get(key);
          if (!set) member.writes.set(key, (set = new Set()));
          set.add(fn);
          return () => set.delete(fn);
        },
        storage: (shared) => ({
          get: (key) => shared.get(key),
          set: (key, value) => {
            shared.set(key, value);
            announce(member, key);
          },
          remove: (key) => {
            shared.remove(key);
            announce(member, key);
          },
          keys: () => shared.keys(),
        }),
        close: () => {
          member.closed = true;
        },
      };
      member.tab = tab;
      members.push(member);
      return tab;
    },
    announceWrite: (from, key) => announce(members.find((m) => m.tab === from) ?? null, key),
  };
  return bus;
}
