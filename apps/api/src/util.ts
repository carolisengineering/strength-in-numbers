/** Small helpers the API used to write in place (refactor PR 1). None touches a SQL statement's text. */
import { milliToDecimalString } from "@sin/core";
import { rawSqlState } from "./repositories/pg-errors.js";

/** The `error_class` log field: the thrown value's class name, or its `typeof` when it has none. */
export function errorClass(err: unknown): string {
  return (err as Error)?.constructor?.name ?? typeof err;
}

/** A `Date`'s UTC calendar day as `YYYY-MM-DD` (a `date` column reads back as UTC midnight). */
export function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Rows grouped by `key`, keys in first-seen order and rows in input order within a key. */
export function groupBy<T>(rows: Iterable<T>, key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = out.get(k);
    if (list) list.push(row);
    else out.set(k, [row]);
  }
  return out;
}

/** A V8 call-frame line: `at`, an optional function name, a file path, `file://` URL or `node:` module, `:line:column`. */
const FRAME_LINE =
  /^at (?:[\w$.<>#[\] -]+ \((?:file:\/\/|node:|\/|[A-Za-z]:\\)[^()]*:\d+:\d+\)|(?:async )?(?:file:\/\/|node:|\/|[A-Za-z]:\\)[^\s()]*:\d+:\d+)$/;
const MAX_FRAMES = 30;

/** A Postgres SQLSTATE as a log field may carry it: five characters of `0–9A–Z` (refactor 2 PR 1 §3.2). */
export const SQLSTATE = /^[0-9A-Z]{5}$/;

/**
 * Refactor 2 PR 1 §3.2: an error's call frames only, never its message. The header (`<name>: <message>`) is removed by
 * its own length first, so a message that holds a line starting with `at ` (a Prisma raw-query message quotes Postgres
 * text) can't pass as a frame; then only lines matching a strict V8 frame pattern are kept, at most 30. `undefined` when
 * `err` isn't an `Error`, its stack doesn't start with its header, or no frame is left. The pattern also admits private
 * (`#go`) and hyphenated names and paths with spaces; the header strip, not the pattern, is what keeps message text out.
 */
export function callFrames(err: unknown): string | undefined {
  if (!(err instanceof Error) || typeof err.stack !== "string") return undefined;
  // V8's own header rule: an empty name or an empty message leaves the other alone. A message changed after the stack
  // was first read is not seen here (the stack keeps the old text); no code path in the API does that.
  const plain = err.name === "" ? err.message : err.message === "" ? err.name : `${err.name}: ${err.message}`;
  // Node's own coded errors put the code in the header: `TypeError [ERR_INVALID_ARG_TYPE]: …`.
  const code = (err as { code?: unknown }).code;
  const coded = typeof code === "string" ? `${err.name} [${code}]: ${err.message}` : undefined;
  const header = err.stack.startsWith(plain) ? plain : coded !== undefined && err.stack.startsWith(coded) ? coded : undefined;
  if (header === undefined) return undefined;
  const frames = err.stack
    .slice(header.length)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => FRAME_LINE.test(l))
    .slice(0, MAX_FRAMES);
  return frames.length > 0 ? frames.join("\n") : undefined;
}

/**
 * Refactor 2 PR 1 §3.5: the fields an operator command's failure line may carry. Codes only, never the message: a Prisma
 * raw-query message can quote row values. `code` is kept only when it is a Prisma `P…` code, `sqlstate` only when it is
 * five characters of `0–9A–Z`.
 */
export function safeErrorFields(err: unknown): { error_class: string; code?: string; sqlstate?: string } {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  const sqlstate = rawSqlState(err);
  return {
    error_class: errorClass(err),
    ...(typeof code === "string" && /^P[1-9]\d{3}$/.test(code) ? { code } : {}),
    ...(sqlstate !== null && SQLSTATE.test(sqlstate) ? { sqlstate } : {}),
  };
}

/** One day in milliseconds. */
export const DAY_MS = 86_400_000;

/**
 * Milli-units to a number, through the decimal string, so the number equals what Postgres `numeric::float8` gives on
 * the read path: the finish response and the GET agree (Spec 07.0 §6.7). `null` stays `null`; `0` is `0`.
 */
export function milliToNumber(milli: number): number;
export function milliToNumber(milli: number | null): number | null;
export function milliToNumber(milli: number | null): number | null {
  return milli === null ? null : Number(milliToDecimalString(milli));
}
