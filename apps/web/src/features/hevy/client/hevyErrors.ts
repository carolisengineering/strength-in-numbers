/**
 * Spec 20.0 AC9: what went wrong talking to Hevy, as a kind. A `HevyError` carries nothing from Hevy's reply (its
 * error text can echo the request) and no `cause` (a cause could hold a request with the key): its
 * `message` is fixed text and the screen shows `HEVY_COPY[kind]`. React-free.
 */

import { ApiError } from "../../../api";
import { makeReporter } from "../../../observability/makeReporter";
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

/** The screen a Hevy report comes from: the key and mapping screens' `hevy`, the send sheet's `hevy-send` (minor 1151), the import's `hevy-import`. */
export type HevyReportSource = "hevy" | "hevy-send" | "hevy-import";

/**
 * A read's failure object is shared by every screen showing that query, so each screen's hook sees the same object;
 * it is reported once. A refetch that fails again is a new object and reports again.
 */
const reportedReads = new WeakSet<object>();

function firstSight(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return true;
  if (reportedReads.has(err)) return false;
  reportedReads.add(err);
  return true;
}

/**
 * The one place a Hevy screen calls `reportError`, under its screen's own source and op. `reportError` reduces every
 * error to a safe description first (refactor 2 PR 3a §3.1), so the app's own throw goes out as itself: the static
 * `HevyAppFault` stand-in that once kept a throw's request (and with it the key) out of a report is retired (§3.4).
 */
export function reportHevyError(err: unknown, tags: { source: HevyReportSource; op: string }): void {
  // Refactor 2 PR 3b §4.3: a screen that re-reads with `fetchQuery` (a download, Check Hevy) reports its own failure,
  // and the query's hook then sees the same object; marking it here keeps the read from reporting it again.
  firstSight(err);
  reportError(err, { source: tags.source, op: tags.op });
}

/**
 * Refactor 2 PR 3a §3.4: the one rule for which Hevy-screen failures are reported, the send's. A `HevyError` only when
 * it is Hevy's server fault or a reply the app can't read. An `ApiError` only when it is neither the network nor a 4xx
 * or 5xx (the 5xx is Carol's call), so a reply from this app's API that the app can't read, or a request it couldn't
 * build, is reported. Anything else is the app's own fault and is reported.
 */
export function hevyReportable(err: unknown): boolean {
  if (err instanceof HevyError) return err.kind === "server" || err.kind === "unexpected_reply";
  if (err instanceof ApiError) return !err.isNetworkError && err.status < 400;
  return true;
}

/**
 * §9: only the Hevy failures worth a look are reported (`server`, `unexpected_reply`, or the app's own throw), through
 * `reportHevyError`. `source` is the screen's `HevyReportSource` (`hevy` by default; the send sheet's `hevy-send`,
 * minors 872, 1006, 1151).
 */
export function reportHevyFailure(err: unknown, op: string, source: HevyReportSource = "hevy"): void {
  if (hevyReportable(err)) reportHevyError(err, { source, op });
}

/** The ops of the Hevy reads that report through `useReportedFailure` (refactor 2 PR 3b §4.3). */
export type HevyReadOp = "load-mapping" | "load-templates" | "load-hevy-user" | "load-hevy-link";

/** Refactor 2 PR 3b §4.3: a Hevy read's failure (mapping, templates, user) under `hevy`, by the one rule, once. */
export const reportHevyReadFailure = makeReporter<HevyReadOp>("hevy", (err) => hevyReportable(err) && firstSight(err));

/** Refactor 2 PR 3b §4.3: a workout's link read under the send's `hevy-send`, by the one rule, once. */
export const reportHevySendReadFailure = makeReporter<HevyReadOp>("hevy-send", (err) => hevyReportable(err) && firstSight(err));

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
