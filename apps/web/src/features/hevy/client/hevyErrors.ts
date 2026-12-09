/**
 * Spec 20.0 AC9: what went wrong talking to Hevy, as a kind. A `HevyError` carries nothing from Hevy's reply (its
 * error text can echo the request) and no `cause` (a cause could hold a request with the key): its
 * `message` is fixed text and the screen shows `HEVY_COPY[kind]`. React-free.
 */

import { ApiError } from "../../../api";
import { reportError } from "../../../observability/reportError";

export type HevyErrorKind =
  | "bad_key"
  | "limit"
  | "rate_limited"
  | "rejected"
  | "not_found"
  | "server"
  | "network"
  | "unexpected_reply"
  | "aborted";

export class HevyError extends Error {
  readonly kind: HevyErrorKind;
  readonly status: number | null;
  readonly retryAfterMs: number | null;

  constructor(kind: HevyErrorKind, opts: { status?: number | null; retryAfterMs?: number | null } = {}) {
    super(`Hevy request failed: ${kind}`);
    this.name = "HevyError";
    this.kind = kind;
    this.status = opts.status ?? null;
    this.retryAfterMs = opts.retryAfterMs ?? null;
  }
}

/** What went wrong, as a kind: a `HevyError`'s own, and `unexpected_reply` for anything else that was thrown. */
export function hevyKindOf(err: unknown): HevyErrorKind {
  return err instanceof HevyError ? err.kind : "unexpected_reply";
}

/** The screen a Hevy report comes from: the key and mapping screens' `hevy`, the send sheet's `hevy-send` (minor 1151). */
export type HevyReportSource = "hevy" | "hevy-send";

/**
 * The app's own fault on a Hevy screen (a `TypeError`, a parse that threw), reported in place of what was thrown: its
 * message is fixed text and it has no `cause`, so nothing the throw held reaches a report (minor 1143).
 */
export class HevyAppFault extends Error {
  constructor() {
    super("App failure on a Hevy screen");
    this.name = "HevyAppFault";
  }
}

/** A thrown value's type, as a static tag: an `Error`'s plain-letter name (up to 40), else `Error` or `non-error`. */
function thrownTag(err: unknown): string {
  if (!(err instanceof Error)) return "non-error";
  return /^[A-Za-z]{1,40}$/.test(err.name) ? err.name : "Error";
}

/**
 * The one place a Hevy screen calls `reportError`. An `ApiError` or a `HevyError` goes out as itself under its screen's
 * source; anything else is the app's own fault and goes out as a static `HevyAppFault` under `hevy-app`, tagged with
 * the screen, the op and the thrown type. A Hevy screen's throw can hold a request, and a request can hold the key, so
 * these reports stay stricter than `reportUnexpected` (minors 1142, 1143).
 */
export function reportHevyError(err: unknown, tags: { source: HevyReportSource; op: string }): void {
  if (err instanceof ApiError || err instanceof HevyError) {
    reportError(err, { source: tags.source, op: tags.op });
    return;
  }
  reportError(new HevyAppFault(), { source: "hevy-app", screen: tags.source, op: tags.op, thrown: thrownTag(err) });
}

/**
 * §9: only the Hevy failures worth a look are reported (`server`, `unexpected_reply`), through `reportHevyError`, so
 * the app's own throw goes out as a static `HevyAppFault`. `source` is the screen's `HevyReportSource` (`hevy` by
 * default; the send sheet's `hevy-send`, minors 872, 1006, 1151).
 */
export function reportHevyFailure(err: unknown, op: string, source: HevyReportSource = "hevy"): void {
  const kind = hevyKindOf(err);
  if (kind === "unexpected_reply" || kind === "server") reportHevyError(err, { source, op });
}

/** Hevy's error text for its custom-exercise cap (20.2 AC14); any other 403 is a key Hevy refused. */
const CUSTOM_EXERCISE_LIMIT = "exceeds-custom-exercise-limit";

/** The kind of a non-2xx reply. The body is read only for the 403 limit text and is then dropped. */
export function classifyHevyResponse(status: number, body: unknown): HevyErrorKind {
  if (status === 401) return "bad_key";
  if (status === 403) {
    const error = typeof body === "object" && body !== null ? (body as { error?: unknown }).error : undefined;
    return error === CUSTOM_EXERCISE_LIMIT ? "limit" : "bad_key";
  }
  if (status === 429) return "rate_limited";
  if (status === 404) return "not_found";
  if (status >= 500) return "server";
  return "rejected";
}

/** At most 5 minutes, like the app's own API client (`api/problem.ts`): a huge value must not freeze every request. */
export const HEVY_RETRY_AFTER_CAP_MS = 5 * 60 * 1000;

/**
 * `Retry-After` in milliseconds from `nowMs`: whole seconds or an HTTP date (a past date is 0), capped at
 * `HEVY_RETRY_AFTER_CAP_MS`; anything else is `null`. An HTTP date has a month or weekday name, so a bare number
 * like `1.5` (which `Date.parse` would read as a year) is not one.
 */
export function parseRetryAfter(value: string | null, nowMs: number): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Math.min(Number(trimmed) * 1000, HEVY_RETRY_AFTER_CAP_MS);
  if (!/[a-z]/i.test(trimmed)) return null;
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return null;
  return Math.min(Math.max(0, at - nowMs), HEVY_RETRY_AFTER_CAP_MS);
}
