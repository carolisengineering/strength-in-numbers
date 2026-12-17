import { localStorageAdapter, watchExternalWrites, type StorageAdapter } from "../storage/storage";

/** How a preference's value is stored: `parse(null)` is the default, and `format` returning `null` removes the key. */
export interface PreferenceCodec<T> {
  parse(raw: string | null): T;
  format(value: T): string | null;
}

/**
 * Refactor 2 PR 3b §4.4: told once per instance per op when the device's storage refuses a read or a write. A call
 * that returns `false` wasn't heard (the theme's first read comes before any report sender), so the op is told again
 * at its next refusal (3b-2 review).
 */
export interface DevicePreferenceOptions {
  onRefused?: (op: "read" | "write") => boolean | void;
}

/** Each preference module's own test reset, registered when the module loads (refactor 2 PR 3b §4.4). */
const testResets = new Set<() => void>();

/**
 * Register a preference module's test reset. The web test setup runs them all through `resetDevicePreferencesForTests`,
 * so it imports only this file, never the modules themselves, which report a refusal: setup reaches no module it
 * mocks (minor 959). A module a test file never loaded has nothing to reset.
 */
export function onDevicePreferenceTestReset(reset: () => void): void {
  testResets.add(reset);
}

/** Run every registered preference reset (the web test setup, after each test). */
export function resetDevicePreferencesForTests(): void {
  for (const reset of testResets) reset();
}

/** The watch of an instance on a passed adapter: it hears no other tab (minor 901). */
const watchNothing: typeof watchExternalWrites = () => () => {};

/**
 * One per-device preference under one key (refactor PR 7b): theme, keep-awake and Hevy auto-push. React-free.
 *
 * A write the storage refuses (private mode, a full quota) is held for this page view, so what a screen shows and what
 * the app does agree; a successful write clears the hold. Listeners hear every write, a refused one included, and,
 * once subscribed, another tab's write, through the instance's one watcher, kept while anything subscribes (minor
 * 1136). That write is what storage now holds, so it replaces a held value whether or not anything subscribes: a held
 * value watches for it until the hold goes (#443), and only then.
 *
 * With no `storage`, it uses the device's own (whose adapter reads the browser's storage lazily on every call, so a
 * privacy mode whose getter throws lands inside the `try`s below, never in the constructor). Only then does it hear
 * other tabs by default: an instance on a passed adapter listens to no other tab unless given a `watch` (minor 901),
 * so a throwaway instance keeps no listener (minor 1090).
 */
export class DevicePreference<T> {
  private held: { value: T } | null = null;
  /** Stops the watch a held value keeps for another tab's write; `null` when nothing is held (#443). */
  private unwatchHold: (() => void) | null = null;
  /** Stops the one watcher every subscriber hears another tab through; `null` while nothing subscribes (minor 1136). */
  private unwatchSubscribers: (() => void) | null = null;
  /** One entry per `subscribe`, so a function subscribed twice counts twice (minor 1218). */
  private readonly subscriptions = new Set<{ listener: () => void }>();
  private readonly storage: StorageAdapter;
  /** How it hears another tab's write to its key; returns the stop. */
  private readonly watch: typeof watchExternalWrites;
  private readonly onRefused: ((op: "read" | "write") => boolean | void) | undefined;
  /** The ops whose refusal this instance has already told (refactor 2 PR 3b §4.4: once per page load). */
  private readonly refusalsTold = new Set<"read" | "write">();

  constructor(
    private readonly key: string,
    private readonly codec: PreferenceCodec<T>,
    storage?: StorageAdapter,
    watch?: typeof watchExternalWrites,
    { onRefused }: DevicePreferenceOptions = {},
  ) {
    this.storage = storage ?? localStorageAdapter();
    this.watch = watch ?? (storage === undefined ? watchExternalWrites : watchNothing);
    this.onRefused = onRefused;
  }

  /** The held value, else the stored one; anything unreadable or unknown is the codec's default. Never throws. */
  read(): T {
    if (this.held !== null) return this.held.value;
    let raw: string | null;
    try {
      raw = this.storage.get(this.key);
    } catch {
      this.refused("read");
      return this.codec.parse(null);
    }
    try {
      return this.codec.parse(raw);
    } catch {
      return this.codec.parse(null);
    }
  }

  /** Store the value (or remove the key); a refused write is held for this page view. Then tell every listener. */
  write(value: T): void {
    let formatted = false;
    let storageRefused = false;
    try {
      const raw = this.codec.format(value);
      formatted = true;
      if (raw === null) this.storage.remove(this.key);
      else this.storage.set(this.key, raw);
      this.held = null;
      this.stopWatchingHold();
    } catch {
      storageRefused = formatted;
      this.held = { value };
      // Subscribers hear another tab through the instance's one watcher, which also stops this one, so a refused write
      // in a listener holds with a fresh watcher (minors 1089, 1136); this one only drops the hold, so nobody hears it
      // twice.
      this.unwatchHold ??= this.watch(this.key, () => {
        this.held = null;
        this.stopWatchingHold();
      });
    }
    // Told after the hold is set, so a reporter can't change what the page holds or keep the listeners from hearing.
    if (storageRefused) this.refused("write");
    this.tell();
  }

  /** Hear this instance's writes and another tab's (which clears a held value). Returns the unsubscribe. */
  subscribe(listener: () => void): () => void {
    const entry = { listener };
    this.subscriptions.add(entry);
    this.unwatchSubscribers ??= this.watch(this.key, () => {
      // Clear the hold once, and stop its watcher with it (minor 1089): one removed mid-event doesn't run, so a refused
      // write in a listener below holds, with a fresh watcher, instead of being dropped later in this event (by the
      // old hold watcher, or by another subscriber's watcher before minor 1136).
      this.held = null;
      this.stopWatchingHold();
      this.tell();
    });
    return () => {
      this.subscriptions.delete(entry);
      if (this.subscriptions.size === 0) {
        this.unwatchSubscribers?.();
        this.unwatchSubscribers = null;
      }
    };
  }

  /** Forget a held value and the refusals told, so one test file's refused write never reaches the next. */
  resetForTests(): void {
    this.refusalsTold.clear();
    this.held = null;
    this.stopWatchingHold();
  }

  /**
   * Call every listener, then throw the first error one threw, so a listener that throws doesn't keep the rest from
   * hearing the change (minor 1216). One that another unsubscribed meanwhile isn't called.
   */
  private tell(): void {
    let failure: { error: unknown } | null = null;
    for (const entry of [...this.subscriptions]) {
      if (!this.subscriptions.has(entry)) continue;
      try {
        entry.listener();
      } catch (error) {
        failure ??= { error };
      }
    }
    if (failure !== null) throw failure.error;
  }

  private refused(op: "read" | "write"): void {
    if (this.refusalsTold.has(op)) return;
    let heard: boolean | void;
    try {
      heard = this.onRefused?.(op);
    } catch {
      return; // a reporter that throws is not heard: the next refusal tells it again
    }
    if (heard === false) return;
    this.refusalsTold.add(op);
  }

  private stopWatchingHold(): void {
    this.unwatchHold?.();
    this.unwatchHold = null;
  }
}
