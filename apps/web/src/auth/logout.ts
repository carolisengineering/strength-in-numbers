import type { Auth0ContextInterface } from "@auth0/auth0-react";

import { reportError } from "../observability/reportError";
import { stopTelemetry } from "../observability/telemetrySender";
import { clearUserData, isOutboxFile, LEGACY_OUTBOX_FILE, outboxKey, SESSION_ENDED_KEY } from "../storage/clearUserData";
import { blockUserDataWrites, localStorageAdapter, type StorageAdapter } from "../storage/storage";
import { defaultTabs } from "../storage/tabs";

/** Spec 06.6 AC24: the channel a sign-out is told on, to every tab of this site. */
export const SESSION_CHANNEL = "sin:session";
export const SIGNED_OUT = { type: "signed-out" } as const;

type Auth0Logout = Auth0ContextInterface["logout"];

/**
 * Spec 06.7 AC9, §6.8. `forced` (a lost session, `useApi`'s `onAuthLost`) keeps every account's unsent workout file,
 * so the same lifter signing back in sends it. `deliberate` (`useSession().logout`) clears the signed-in user's file
 * and keeps other people's (owner O1). No mode clears every outbox file, as before.
 */
type LogoutMode = { kind: "forced" } | { kind: "deliberate"; userId: string };

function keepFor(mode: LogoutMode | undefined): ((key: string) => boolean) | undefined {
  if (mode === undefined) return undefined;
  // A legacy file is kept too: a session lost before the outbox loaded (and adopted it) must not lose its sets.
  if (mode.kind === "forced") return (key) => key === LEGACY_OUTBOX_FILE || isOutboxFile(key);
  const own = outboxKey(mode.userId);
  return (key) => isOutboxFile(key) && key !== own;
}

/**
 * The one logout path (Spec 06.0 §6.7, AC20). Stops further user-data writes
 * (Spec 06.1 AC13), clears every user-scoped storage key, then hands off to
 * Auth0. Clearing comes first because the Auth0 redirect unloads the page.
 * Every caller that ends a session goes through here — a test fails if another
 * file builds `logoutParams`.
 */
export function logoutAndClear(
  auth0Logout: Auth0Logout,
  storage: StorageAdapter = localStorageAdapter(),
  mode?: LogoutMode,
): void {
  // Spec 13.2 AC23: the batch goes unsent. First, because the Auth0 redirect hides the page, which would send it.
  stopTelemetry();
  // Spec 06.6 AC24, AC25: a sign-out the lifter chose (or an account deleted) ends every tab's session. The marker goes
  // first, so a tab that hasn't heard yet stores nothing; a forced one (a lost session) is this tab's alone (D11).
  if (mode?.kind !== "forced") {
    try {
      storage.set(SESSION_ENDED_KEY, "1");
    } catch {
      // Storage that refuses the marker refuses the clear too; the other tabs still hear the message.
    }
    defaultTabs()?.channel(SESSION_CHANNEL).post(SIGNED_OUT);
  }
  blockUserDataWrites();
  clearUserData(storage, { keep: keepFor(mode), onFailed: (error) => reportError(error, { source: "user-data", op: "remove" }) });
  void auth0Logout({ logoutParams: { returnTo: window.location.origin } });
}

/**
 * Spec 06.6 AC24: another tab signed out. This tab stores nothing more and drops Auth0's memory of the session
 * (`openUrl: false`: no redirect, so the signing-out tab's own redirect is the only one); the caller shows the front
 * door. Nothing is cleared here: the other tab already cleared.
 */
export function receiveSignOut(auth0Logout: Auth0Logout): void {
  stopTelemetry();
  blockUserDataWrites();
  void auth0Logout({ openUrl: false });
}
