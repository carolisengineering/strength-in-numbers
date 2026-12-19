import { describeError, type ErrorDescription } from "./describeError";
import type { ReportSource } from "./reportSources";

/**
 * Error-reporting seam (Spec 04.0 §9, shipped by Spec 04.1 §9). Callers pass the error and a `ReportContext` of
 * **static** strings; never a token, `email`, `displayName`, or anything else user-identifying (DESIGN §8.1).
 *
 * Refactor 2 PR 3a §3.1: the error is reduced to a safe description (`describeError`) first, and only
 * `{ description, context }` goes on, to the sender `bootstrap()` installs (`installSender`; Spec 13.1's Sentry sender,
 * or a no-op while tracking is off). Nothing past `describeError` holds the error object. A throw anywhere in here is
 * swallowed, so a caller can fire and forget from an error path.
 *
 * Kept React-free and DOM-free so the API client and a future React Native app can call it unchanged.
 */
/**
 * Every report names the source that owns the failed operation and the operation (refactor 2 PR 3a §3.2); any other
 * tag is one of `REPORT_TAG_KEYS`, with a static value. `observability/reportUnexpected.test.ts` checks every call.
 */
export type ReportContext = { readonly source: ReportSource; readonly op: string } & Readonly<Record<string, string>>;

/** What a sender receives. */
export interface ErrorReport {
  readonly description: ErrorDescription;
  readonly context: ReportContext;
}

// The no-op until `bootstrap()` installs Spec 13.1's Sentry sender, and for good when tracking is off.
const noSend = (): void => {};
let send: (report: ErrorReport) => void = noSend;

/** Installs the sender (`bootstrap()`'s Sentry sender, Spec 13.1, and tests); `null` restores the no-op. */
export function installSender(fn: ((report: ErrorReport) => void) | null): void {
  send = fn ?? noSend;
}

/**
 * Whether a sender took the report (refactor 2 PR 3b-2 review): `false` before one is installed, or when it threw, so
 * a site that reports something once per page load (a device preference's refusal) can tell it again later.
 */
export function reportError(error: unknown, context: ReportContext): boolean {
  if (send === noSend) return false;
  try {
    send({ description: describeError(error), context });
    return true;
  } catch {
    // A report must never become a second failure.
    return false;
  }
}
