import { describeError, type ErrorDescription } from "./describeError";

/**
 * Error-reporting seam (Spec 04.0 §9, shipped by Spec 04.1 §9). Callers pass the error and a small bag of **static**
 * string tags; never a token, `email`, `displayName`, or anything else user-identifying (DESIGN §8.1).
 *
 * Refactor 2 PR 3a §3.1: the error is reduced to a safe description (`describeError`) first, and only
 * `{ description, context }` goes on, to a sender that stays a no-op until Spec 13.1 installs one (`installSender`,
 * which `bootstrap()` will call). Nothing past `describeError` holds the error object. A throw anywhere in here is
 * swallowed, so a caller can fire and forget from an error path.
 *
 * Kept React-free and DOM-free so the API client and a future React Native app can call it unchanged.
 */
export type ErrorContext = Readonly<Record<string, string>>;

/** What a sender receives. */
export interface ErrorReport {
  readonly description: ErrorDescription;
  readonly context: ErrorContext;
}

const NO_CONTEXT: ErrorContext = Object.freeze({});

// Intentionally empty until Spec 13.1 (refactor 2 PR 9).
const noSend = (): void => {};
let send: (report: ErrorReport) => void = noSend;

/** Installs the sender (Spec 13.1's `bootstrap()`, and tests); `null` restores the no-op. */
export function installSender(fn: ((report: ErrorReport) => void) | null): void {
  send = fn ?? noSend;
}

export function reportError(error: unknown, context?: ErrorContext): void {
  try {
    send({ description: describeError(error), context: context ?? NO_CONTEXT });
  } catch {
    // A report must never become a second failure.
  }
}
