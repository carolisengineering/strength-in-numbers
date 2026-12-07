import { localStorageAdapter, watchExternalWrites, type StorageAdapter } from "../storage/storage";

/** How a preference's value is stored: `parse(null)` is the default, and `format` returning `null` removes the key. */
export interface PreferenceCodec<T> {
  parse(raw: string | null): T;
  format(value: T): string | null;
}

/** The watch of an instance on a passed adapter: it hears no other tab (minor 901). */
const watchNothing: typeof watchExternalWrites = () => () => {};

/**
 * One per-device preference under one key (refactor PR 7b): theme, keep-awake and Hevy auto-push. React-free.
 *
 * A write the storage refuses (private mode, a full quota) is held for this page view, so what a screen shows and what
 * the app does agree; a successful write clears the hold. Listeners hear every write, a refused one included, and,
 * once subscribed, another tab's write. That write is what storage now holds, so it replaces a held value whether or
 * not anything subscribes: a held value watches for it until the hold goes (#443), and only then.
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
  private readonly listeners = new Set<() => void>();
  private readonly storage: StorageAdapter;
  /** How it hears another tab's write to its key; returns the stop. */
  private readonly watch: typeof watchExternalWrites;

  constructor(
    private readonly key: string,
    private readonly codec: PreferenceCodec<T>,
    storage?: StorageAdapter,
    watch?: typeof watchExternalWrites,
  ) {
    this.storage = storage ?? localStorageAdapter();
    this.watch = watch ?? (storage === undefined ? watchExternalWrites : watchNothing);
  }

  /** The held value, else the stored one; anything unreadable or unknown is the codec's default. Never throws. */
  read(): T {
    if (this.held !== null) return this.held.value;
    try {
      return this.codec.parse(this.storage.get(this.key));
    } catch {
      return this.codec.parse(null);
    }
  }

  /** Store the value (or remove the key); a refused write is held for this page view. Then tell every listener. */
  write(value: T): void {
    try {
      const raw = this.codec.format(value);
      if (raw === null) this.storage.remove(this.key);
      else this.storage.set(this.key, raw);
      this.held = null;
      this.stopWatchingHold();
    } catch {
      this.held = { value };
      // Subscribers hear another tab through their own watchers, which also stop this one (minor 1089); it only drops
      // the hold, so nobody hears it twice.
      this.unwatchHold ??= this.watch(this.key, () => {
        this.held = null;
        this.stopWatchingHold();
      });
    }
    for (const listener of [...this.listeners]) listener();
  }

  /** Hear this instance's writes and another tab's (which clears a held value). Returns the unsubscribe. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    const unwatch = this.watch(this.key, () => {
      // Stop the hold's watcher with the hold (minor 1089): one removed mid-event doesn't run, so a refused write in
      // the listener below holds, with a fresh watcher, instead of being dropped by the old one later in this event.
      this.held = null;
      this.stopWatchingHold();
      listener();
    });
    return () => {
      this.listeners.delete(listener);
      unwatch();
    };
  }

  /** Forget a held value, so one test file's refused write never reaches the next. */
  resetForTests(): void {
    this.held = null;
    this.stopWatchingHold();
  }

  private stopWatchingHold(): void {
    this.unwatchHold?.();
    this.unwatchHold = null;
  }
}
