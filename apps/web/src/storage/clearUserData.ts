import type { StorageAdapter } from "./storage";

/**
 * Every prefix under which the app persists user-scoped data. Anything new
 * that writes per-user data to storage adds its prefix here so logout clears
 * it (Spec 06.0 §3, AC20).
 */
export const USER_DATA_KEY_PREFIXES: readonly string[] = [
  "sin:catalog:",
  "sin:recents:",
  "sin:workout:",
  // Spec 20.0 AC2: the Hevy key (`features/hevy/keyStore.ts`).
  "sin:hevy:",
];

export const isUserDataKey = (key: string): boolean =>
  USER_DATA_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));

/**
 * Spec 06.6 AC25: set to `"1"` by a deliberate or account-deleted sign-out before it clears, and read by every tab's
 * `localStorageAdapter().set`, which refuses a user-data key while it is there. Outside `USER_DATA_KEY_PREFIXES`, so the
 * clear keeps it; `ProtectedLayout` removes it once `me` has loaded after the next sign-in. It holds no id or name.
 */
export const SESSION_ENDED_KEY = "sin:session:ended";

/** Spec 06.7 AC8: each account's workout outbox file is `sin:workout:outbox:<userId>` (the outbox builds its key from this). */
export const OUTBOX_FILE_PREFIX = "sin:workout:outbox:";
/** Spec 06.7 AC9: a per-account outbox file (never the legacy single file `sin:workout:outbox`). */
export const isOutboxFile = (key: string): boolean => key.startsWith(OUTBOX_FILE_PREFIX);
/** The single outbox file of releases before Spec 06.7: adopted into the per-account file on the outbox's first load. */
export const LEGACY_OUTBOX_FILE = "sin:workout:outbox";

/** Spec 06.7 AC8: one outbox file per account, so a forced sign-out can keep it and another person never reads it. */
export const outboxKey = (userId: string): string => `${OUTBOX_FILE_PREFIX}${userId}`;

/**
 * Remove every user-scoped key — for every user, not only the current one — except those `keep` keeps (Spec 06.7
 * AC9: a forced sign-out keeps unsent workout data). Never throws: it runs on the logout path, which must always complete.
 * A failure goes to `onFailed` (refactor 2 PR 3b §4.4), whose caller reports it.
 */
export function clearUserData(
  storage: StorageAdapter,
  { keep, onFailed }: { keep?: (key: string) => boolean; onFailed?: (error: unknown) => void } = {},
): void {
  try {
    for (const key of storage.keys()) {
      if (isUserDataKey(key) && !keep?.(key)) storage.remove(key);
    }
  } catch (error) {
    // Usually storage is unavailable, so nothing was persisted; a key left behind could leak, so it is said. Its own
    // throw is swallowed: the logout must still complete.
    try {
      onFailed?.(error);
    } catch {
      // nothing more to do
    }
  }
}
