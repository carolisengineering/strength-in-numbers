import { FRAME_PATTERN, SAFARI_FRAME_PATTERN } from "./describeError";
import type { ErrorReport } from "./reportError";
import { REPORT_TAG_KEYS } from "./reportSources";

/**
 * Spec 13.1 §5.1 — the error event the web may send, built from a report's `{ description, context }` and nothing else,
 * and the allow-list `beforeSend` rebuilds every outgoing event from (AC18, AC20, AC21). Pure: React-free and DOM-free;
 * `sentryClient.ts` passes the page's origin in.
 */

/** The only top-level keys an event may carry on the wire. No `contexts`: the web has no tracing (Phase A's review). */
export const ALLOWED_WEB_EVENT_KEYS = [
  "event_id",
  "timestamp",
  "platform",
  "level",
  "release",
  "environment",
  "exception",
  "tags",
  "fingerprint",
  "sdk",
  "debug_meta",
] as const;

/** The description's tag fields, then `REPORT_TAG_KEYS`, so a tag the report scan allows is one the sender keeps. */
export const ALLOWED_WEB_TAGS: readonly string[] = [
  ...new Set(["source", "op", "kind", "status", "slug", "request_id", "hevy_kind", "issue_count", ...REPORT_TAG_KEYS]),
];

/** The context tags that tell two otherwise equal reports apart (the owner call of 2026-12-16). */
const GROUP_TAGS = ["directive", "blocked_origin", "preference", "reason", "code"] as const;
/** The description's own tag fields. `request_id` comes only from here (AC4), never from the context. */
const DESCRIPTION_TAGS = ["kind", "status", "slug", "request_id", "hevy_kind", "issue_count"] as const;
const TAG_VALUE = /^[A-Za-z0-9_.:/ -]{0,100}$/;
const MAX_FRAMES = 30;

export interface WebFrame {
  filename: string;
  function?: string;
  lineno: number;
  colno: number;
}

export interface WebEvent {
  platform: "javascript";
  level: "error";
  release?: string;
  environment: string;
  exception: { values: [{ type: string; value: string; stacktrace?: { frames: WebFrame[] } }] };
  tags: Record<string, string>;
  fingerprint: string[];
}

interface BuildOptions {
  origin: string;
  environment: string;
  release: string | undefined;
}

const isApiShape = (d: ErrorReport["description"]): d is Extract<ErrorReport["description"], { kind: unknown }> => "kind" in d;

/** One frame line as `{ filename, function, lineno, colno }`: accepted by one of 3a's patterns, then split. */
function parseFrame(line: string): WebFrame | null {
  let name = "";
  let location: string;
  if (FRAME_PATTERN.test(line)) {
    const rest = line.slice(3);
    const open = rest.lastIndexOf(" (");
    if (rest.endsWith(")") && open !== -1) {
      name = rest.slice(0, open);
      location = rest.slice(open + 2, -1);
    } else {
      location = rest;
    }
    name = name.replace(/^(?:async |new )/, "").replace(/ \[as [\w$]+\]$/, "");
  } else if (SAFARI_FRAME_PATTERN.test(line)) {
    const at = line.indexOf("@");
    if (at !== -1) {
      name = line.slice(0, at);
      location = line.slice(at + 1);
    } else {
      location = line;
    }
  } else {
    return null;
  }
  const match = /^(.*):(\d+):(\d+)$/.exec(location);
  if (match === null) return null;
  const [, filename = "", lineno = "", colno = ""] = match;
  return { filename, ...(name === "" ? {} : { function: name }), lineno: Number(lineno), colno: Number(colno) };
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** The description's frames, from this origin only, oldest first (Sentry's order), at most 30. */
function framesOf(report: ErrorReport, origin: string): WebFrame[] {
  const description = report.description;
  if (!("frames" in description) || typeof description.frames !== "string") return [];
  return description.frames
    .split("\n")
    .map((line) => parseFrame(line.trim()))
    .filter((frame): frame is WebFrame => frame !== null && originOf(frame.filename) === origin)
    .slice(0, MAX_FRAMES)
    .reverse();
}

const tagValue = (value: unknown): string | null => {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value);
  return TAG_VALUE.test(text) ? text : null;
};

/** `source`, `op`, the description's fields, then the context's `REPORT_TAG_KEYS`, each kept only if its value is safe. */
function tagsOf(report: ErrorReport): Record<string, string> {
  const tags: Record<string, string> = {};
  const put = (key: string, value: unknown): void => {
    if (!ALLOWED_WEB_TAGS.includes(key) || key in tags) return;
    const text = tagValue(value);
    if (text !== null) tags[key] = text;
  };
  put("source", report.context.source);
  put("op", report.context.op);
  const description = report.description as Record<string, unknown>;
  for (const key of DESCRIPTION_TAGS) if (key in description) put(key, description[key]);
  for (const key of REPORT_TAG_KEYS) if (key !== "request_id" && key in report.context) put(key, report.context[key]);
  return tags;
}

const typeOf = (report: ErrorReport): string => (isApiShape(report.description) ? "ApiError" : report.description.thrown);

export function buildWebEvent(report: ErrorReport, opts: BuildOptions): WebEvent {
  const { description, context } = report;
  const type = typeOf(report);
  const detail = isApiShape(description) ? [String(description.status), description.slug] : [type];
  const frames = framesOf(report, opts.origin);
  const tags = tagsOf(report);
  const fingerprint =
    frames.length > 0
      ? ["{{ default }}", context.source, context.op]
      : [
          context.source,
          context.op,
          type,
          ...(isApiShape(description) ? detail : []),
          ...GROUP_TAGS.filter((key) => key in tags).map((key) => `${key}=${tags[key]}`),
        ];
  return {
    platform: "javascript",
    level: "error",
    ...(opts.release === undefined ? {} : { release: opts.release }),
    environment: opts.environment,
    exception: {
      values: [
        {
          type,
          value: [context.source, context.op, ...detail].join(" "),
          ...(frames.length > 0 ? { stacktrace: { frames } } : {}),
        },
      ],
    },
    tags,
    fingerprint,
  };
}

/** Two reports are the same when only their request ids differ (AC22, with the owner call's tags). */
export function repeatKey(report: ErrorReport): string {
  const description = Object.fromEntries(Object.entries(report.description).filter(([key]) => key !== "request_id"));
  const group = GROUP_TAGS.map((key) => report.context[key] ?? null);
  return JSON.stringify([report.context.source, report.context.op, description, group]);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A new object holding only `keys` of `value` that are present. */
function pick(value: unknown, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!isRecord(value)) return out;
  for (const key of keys) if (key in value) out[key] = value[key];
  return out;
}

const pickFrames = (frames: unknown): Record<string, unknown>[] =>
  Array.isArray(frames) ? frames.map((frame) => pick(frame, ["filename", "function", "lineno", "colno"])) : [];

function pickException(exception: unknown): Record<string, unknown> {
  const values = isRecord(exception) && Array.isArray(exception.values) ? exception.values : [];
  return {
    values: values.map((value) => {
      const picked = pick(value, ["type", "value"]);
      if (isRecord(value) && isRecord(value.stacktrace)) picked.stacktrace = { frames: pickFrames(value.stacktrace.frames) };
      return picked;
    }),
  };
}

function pickTags(tags: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isRecord(tags)) return out;
  for (const key of ALLOWED_WEB_TAGS) {
    const text = key in tags ? tagValue(tags[key]) : null;
    if (text !== null) out[key] = text;
  }
  return out;
}

function pickSdk(sdk: unknown): Record<string, unknown> {
  const picked = pick(sdk, ["name", "version"]);
  if (isRecord(sdk) && isRecord(sdk.settings)) picked.settings = pick(sdk.settings, ["infer_ip"]);
  return picked;
}

function pickDebugMeta(meta: unknown): Record<string, unknown> {
  const images = isRecord(meta) && Array.isArray(meta.images) ? meta.images : [];
  return { images: images.map((image) => pick(image, ["type", "code_file", "debug_id"])) };
}

/**
 * AC20 / §6.4: a new event built by picking the allowed keys, and the allowed keys of each nested object, from the
 * SDK's. Nothing is deleted from the SDK's object, so a key an SDK upgrade adds is absent because it was never picked.
 */
export function pickWebEvent(event: object): object {
  const source = event as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of ALLOWED_WEB_EVENT_KEYS) {
    if (!(key in source)) continue;
    const value = source[key];
    if (key === "exception") out[key] = pickException(value);
    else if (key === "tags") out[key] = pickTags(value);
    else if (key === "sdk") out[key] = pickSdk(value);
    else if (key === "debug_meta") out[key] = pickDebugMeta(value);
    else if (key === "fingerprint") out[key] = Array.isArray(value) ? value.filter((part) => typeof part === "string") : [];
    else if (value === null || typeof value !== "object") out[key] = value;
  }
  return out;
}
