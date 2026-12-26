/**
 * Spec 06.6: the one module that names the browser's Web Locks API and `BroadcastChannel` (AC29's scan). Everything that
 * co-operates across tabs (the outbox, sign-out) reaches them through `defaultTabs()`, so tests install fakes
 * (`src/test/tabFakes.ts`) and jsdom, which has neither, never touches the real ones.
 */

/** A named lock only one tab of the site holds at a time; the others wait in line. `steal` takes it from the holder. */
export interface TabLocks {
  /** Resolves when `cb`'s result settles (the lock is released then); rejects when the lock is stolen from this request. */
  request(name: string, options: { steal?: boolean }, cb: () => void | Promise<void>): Promise<void>;
}

/** A same-site message line between tabs. A post reaches every other tab's channel of the same name, never this tab's. */
export interface TabChannel {
  post(message: unknown): void;
  subscribe(fn: (message: unknown) => void): () => void;
  close(): void;
}

export interface Tabs {
  locks: TabLocks;
  /** One channel per name per tab: two callers in one tab share it, so neither hears the other's posts as another tab's. */
  channel(name: string): TabChannel;
  /**
   * Test-only: another tab's write to a key. The browser's tabs leave it out, and the stores use the `storage` event
   * (`watchExternalWrites`); two app trees in one test page share one window, which fires no such event between them.
   */
  externalWrites?: (key: string, onWrite: () => void) => () => void;
}

/** Both APIs exist (Safari 15.4+, Chrome 69+, Firefox 96+). Without either, the outbox keeps 06.2's guard (§6.7). */
export function tabsAvailable(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.locks?.request === "function" &&
    typeof BroadcastChannel === "function"
  );
}

let installed: Tabs | null | undefined;
let browser: Tabs | null = null;

/** Test-only: what `defaultTabs()` returns; `undefined` goes back to the browser's. */
export function setTabsForTests(tabs: Tabs | null | undefined): void {
  installed = tabs;
}

/** The browser's tabs, or what a test installed; `null` when the browser lacks either API. */
export function defaultTabs(): Tabs | null {
  if (installed !== undefined) return installed;
  if (!tabsAvailable()) return null;
  browser ??= browserTabs();
  return browser;
}

function browserTabs(): Tabs {
  const channels = new Map<string, TabChannel>();
  return {
    locks: {
      request: async (name, options, cb) => {
        await navigator.locks.request(name, { mode: "exclusive", steal: options.steal === true }, async () => {
          await cb();
        });
      },
    },
    channel: (name) => {
      const existing = channels.get(name);
      if (existing) return existing;
      const bc = new BroadcastChannel(name);
      const made: TabChannel = {
        post: (message) => bc.postMessage(message),
        subscribe: (fn) => {
          const listener = (event: MessageEvent) => fn(event.data);
          bc.addEventListener("message", listener);
          return () => bc.removeEventListener("message", listener);
        },
        close: () => {
          channels.delete(name);
          bc.close();
        },
      };
      channels.set(name, made);
      return made;
    },
  };
}
