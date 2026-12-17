import type { StorageAdapter } from "./storage";

/** What a read found. Each store decides what to report and what to do about it; this file never reports. */
export type StoredRead<T> =
  | { kind: "absent" }
  | { kind: "value"; value: NonNullable<T> }
  /** Bad JSON (`json`), or a value the parse refused (null or undefined) or threw on (`refused`); the read removed the key. */
  | { kind: "unreadable"; removed: true; reason: UnreadableReason }
  /** The same, but the remove threw: the bad value may still be stored. */
  | { kind: "unreadable"; removed: false; removeError: unknown; reason: UnreadableReason }
  /** The storage read itself threw. */
  | { kind: "blocked"; error: unknown };

/** Why a stored file was unreadable (refactor 2 PR 3b §4.4), a report's `reason` tag. */
export type UnreadableReason = "json" | "refused";

export type WriteResult = { ok: true } | { ok: false; error: unknown };

/**
 * One stored JSON file under one key: read, check, remove a bad value, write. The mechanics only (refactor PR 7a):
 * it keeps no flag and never reports, so each store keeps its own reporting, once-flag, other-user and retry rules.
 * `W` is what is written, when it differs from what the parse returns (the outbox's parse also counts skipped ops).
 */
export class StoredFile<T, W = T> {
  constructor(
    private readonly storage: StorageAdapter,
    private readonly key: string,
    private readonly parse: (json: unknown) => T | null,
  ) {}

  read(): StoredRead<T> {
    let raw: string | null;
    try {
      raw = this.storage.get(this.key);
    } catch (error) {
      return { kind: "blocked", error };
    }
    if (raw === null) return { kind: "absent" };
    let json: unknown;
    let value: T | null | undefined = null;
    let reason: UnreadableReason = "refused";
    try {
      json = JSON.parse(raw);
      try {
        value = this.parse(json);
      } catch {
        value = null;
      }
    } catch {
      reason = "json";
    }
    // null or undefined is a refusal (minor 896).
    if (value != null) return { kind: "value", value };
    try {
      this.storage.remove(this.key);
    } catch (removeError) {
      return { kind: "unreadable", removed: false, removeError, reason };
    }
    return { kind: "unreadable", removed: true, reason };
  }

  /** `null` removes the key. */
  write(value: W | null): WriteResult {
    try {
      if (value === null) this.storage.remove(this.key);
      else this.storage.set(this.key, JSON.stringify(value));
      return { ok: true };
    } catch (error) {
      return { ok: false, error };
    }
  }
}

/** Remove the value under `key` when it belongs to `workoutId`. Every error is swallowed: an unreadable value is left for the next store built to drop. */
export function clearIfWorkout(storage: StorageAdapter, key: string, workoutId: string): void {
  try {
    const raw = storage.get(key);
    if (raw === null) return;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && (parsed as { workoutId?: unknown }).workoutId === workoutId) storage.remove(key);
  } catch {
    // Unreadable or blocked: nothing to clear here.
  }
}
