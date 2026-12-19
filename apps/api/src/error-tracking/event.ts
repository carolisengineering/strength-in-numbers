/**
 * Spec 13.1 §5.2, §6.6: the one event the API may send, built from safe fields only. The error is read through
 * `safeErrorFields` and `callFrames` and nothing else, so its message, `cause` and Prisma `meta` can't reach an event,
 * and the SDK is handed a finished event, never an `Error`. `pickServerEvent` is the last gate, in `beforeSend`.
 */
import { callFrames, safeErrorFields } from "../util.js";

export type ErrorEventName = "request_error" | "rls_violation" | "process_fatal" | "startup_failed" | "sentry_boot_check";

export interface CaptureInput {
  event: ErrorEventName;
  err?: unknown;
  route?: string | null;
  slug?: string;
  sqlstate?: string;
  requestId?: string;
  traceId?: string;
  /** The same sampled span's id, so the event's trace context is this request's (with `traceId`). */
  spanId?: string;
  origin?: "unhandledRejection" | "uncaughtException" | "startup";
}

export interface ServerFrame {
  filename: string;
  function?: string;
  lineno: number;
  colno: number;
}

/**
 * §5.2 without `event_id` and `timestamp`, which the SDK adds. `contexts.trace` is set from the request's own sampled
 * span: the SDK's scope holds one trace for the whole process, and `pickServerEvent` keeps a trace context only when it
 * matches the `trace_id` tag (final review).
 */
export interface ServerEvent {
  platform: "node";
  level: "fatal" | "error" | "info";
  release?: string;
  environment: string;
  server_name: "si-api";
  exception: { values: [{ type: string; value: string; stacktrace?: { frames: ServerFrame[] } }] };
  tags: Record<string, string>;
  fingerprint: string[];
  contexts?: { trace: { trace_id: string; span_id: string } };
}

/** §5.2: the web list minus `debug_meta`, plus `server_name`; `contexts` is limited to `runtime` and `trace`. */
export const ALLOWED_SERVER_EVENT_KEYS: readonly string[] = [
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
  "contexts",
  "server_name",
];

/** §5.2: exactly the log line's safe fields, plus `origin` and `suppressed`. */
export const ALLOWED_SERVER_TAGS: readonly string[] = [
  "event",
  "error_class",
  "code",
  "sqlstate",
  "route",
  "slug",
  "request_id",
  "trace_id",
  "origin",
  "suppressed",
];

/** §7: a class name of plain letters, at most 40, else `Error`. */
const CLASS_NAME = /^[A-Za-z]{1,40}$/;
/** Review focus 2: the web's own request-id rule. A token's dots fail it, so a token sent as `X-Request-Id` stays home. */
const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;
const TRACE_ID = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;
/** One of `callFrames`' lines: `at fn (file:line:col)` or `at file:line:col`. */
const FRAME = /^at (?:(.+?) \((.+):(\d+):(\d+)\)|(?:async )?(.+):(\d+):(\d+))$/;

const LEVELS: Record<ErrorEventName, ServerEvent["level"]> = {
  request_error: "error",
  rls_violation: "error",
  process_fatal: "fatal",
  startup_failed: "fatal",
  sentry_boot_check: "info",
};

/** The safe fields of `input.err`, or none when there is no error. The given `sqlstate` wins over the error's. */
function safeFields(input: CaptureInput): { error_class?: string; code?: string; sqlstate?: string } {
  const fields: Partial<ReturnType<typeof safeErrorFields>> = "err" in input ? safeErrorFields(input.err) : {};
  const errorClass = fields.error_class === undefined ? undefined : CLASS_NAME.test(fields.error_class) ? fields.error_class : "Error";
  const sqlstate = input.sqlstate ?? fields.sqlstate;
  return {
    ...(errorClass === undefined ? {} : { error_class: errorClass }),
    ...(fields.code === undefined ? {} : { code: fields.code }),
    ...(sqlstate === undefined ? {} : { sqlstate }),
  };
}

/** `callFrames`' lines as Sentry frames, oldest first (Sentry's order, so the reverse of the stack). */
function framesOf(err: unknown): ServerFrame[] {
  const lines = callFrames(err);
  if (lines === undefined) return [];
  const frames: ServerFrame[] = [];
  for (const line of lines.split("\n")) {
    const m = FRAME.exec(line);
    if (m === null) continue;
    const named = m[1] !== undefined;
    const fn = named ? m[1]!.replace(/^async /, "") : undefined;
    const file = (named ? m[2]! : m[5]!).replace(/^file:\/\//, "");
    frames.push({
      filename: file,
      ...(fn === undefined ? {} : { function: fn }),
      lineno: Number(named ? m[3] : m[6]),
      colno: Number(named ? m[4] : m[7]),
    });
  }
  return frames.reverse();
}

/** Spec 13.1 AC11: `event`, `error_class`, `code`, `sqlstate`, `route`, with `""` for a missing part. */
export function fingerprintOf(input: CaptureInput): string[] {
  const fields = safeFields(input);
  return [input.event, fields.error_class ?? "", fields.code ?? "", fields.sqlstate ?? "", input.route ?? ""];
}

/** Spec 13.1 §5.2: the event for one capture. Pure; reads `input.err` only through the two safe helpers. */
export function buildServerEvent(
  input: CaptureInput,
  opts: { environment: string; release: string | undefined; suppressed: number },
): ServerEvent {
  const fields = safeFields(input);
  const tags: Record<string, string> = { event: input.event, ...fields };
  if (typeof input.route === "string") tags.route = input.route;
  if (input.slug !== undefined) tags.slug = input.slug;
  if (input.requestId !== undefined && REQUEST_ID.test(input.requestId)) tags.request_id = input.requestId;
  if (input.traceId !== undefined && TRACE_ID.test(input.traceId)) tags.trace_id = input.traceId;
  if (input.origin !== undefined) tags.origin = input.origin;
  if (opts.suppressed > 0) tags.suppressed = String(opts.suppressed);
  const frames = "err" in input ? framesOf(input.err) : [];
  return {
    platform: "node",
    level: LEVELS[input.event],
    ...(opts.release === undefined ? {} : { release: opts.release }),
    environment: opts.environment,
    server_name: "si-api",
    exception: {
      values: [
        {
          type: fields.error_class ?? input.event,
          value: input.event,
          ...(frames.length === 0 ? {} : { stacktrace: { frames } }),
        },
      ],
    },
    tags,
    fingerprint: fingerprintOf(input),
    ...(tags.trace_id !== undefined && input.spanId !== undefined && SPAN_ID.test(input.spanId)
      ? { contexts: { trace: { trace_id: tags.trace_id, span_id: input.spanId } } }
      : {}),
  };
}

type Plain = Record<string, unknown>;
const isPlain = (value: unknown): value is Plain => typeof value === "object" && value !== null && !Array.isArray(value);

/** The listed keys of `source` whose values are strings or finite numbers, as a new object. */
function pickScalars(source: unknown, keys: readonly string[]): Plain | undefined {
  if (!isPlain(source)) return undefined;
  const out: Plain = {};
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) out[key] = value;
  }
  return out;
}

function pickException(source: unknown): Plain | undefined {
  if (!isPlain(source) || !Array.isArray(source.values)) return undefined;
  const values = source.values.filter(isPlain).map((value) => {
    const out = pickScalars(value, ["type", "value"])!;
    const frames = isPlain(value.stacktrace) && Array.isArray(value.stacktrace.frames) ? value.stacktrace.frames : undefined;
    if (frames !== undefined) out.stacktrace = { frames: frames.map((f) => pickScalars(f, ["filename", "function", "lineno", "colno"]) ?? {}) };
    return out;
  });
  return { values };
}

function pickTags(source: unknown): Plain | undefined {
  if (!isPlain(source)) return undefined;
  const out: Plain = {};
  for (const key of ALLOWED_SERVER_TAGS) if (typeof source[key] === "string") out[key] = source[key];
  return out;
}

/**
 * `trace` is kept only when it is the event's own (its `trace_id` equals the `trace_id` tag): otherwise it is the SDK
 * scope's, one id for the whole process, which would show every error since boot as one trace (final review).
 */
function pickContexts(source: unknown, traceId: unknown): Plain | undefined {
  if (!isPlain(source)) return undefined;
  const out: Plain = {};
  const picked = pickScalars(source.trace, ["trace_id", "span_id", "parent_span_id"]);
  const trace = picked !== undefined && typeof traceId === "string" && picked.trace_id === traceId ? picked : undefined;
  const runtime = pickScalars(source.runtime, ["name", "version"]);
  if (trace !== undefined) out.trace = trace;
  if (runtime !== undefined) out.runtime = runtime;
  return out;
}

/**
 * Spec 13.1 §6.4, §5.2 (the API's `beforeSend`): a new event built by picking `ALLOWED_SERVER_EVENT_KEYS` and
 * re-picking every nested object. It never deletes from its input, so a key an SDK upgrade adds is absent because it
 * was never picked.
 */
export function pickServerEvent(event: object): object {
  const source = event as Plain;
  const out: Plain = {};
  for (const key of ["event_id", "timestamp", "platform", "level", "release", "environment", "server_name"]) {
    const value = source[key];
    if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) out[key] = value;
  }
  const exception = pickException(source.exception);
  if (exception !== undefined) out.exception = exception;
  const tags = pickTags(source.tags);
  if (tags !== undefined) out.tags = tags;
  if (Array.isArray(source.fingerprint)) out.fingerprint = source.fingerprint.filter((p): p is string => typeof p === "string");
  const sdk = pickScalars(source.sdk, ["name", "version"]);
  if (sdk !== undefined) out.sdk = sdk;
  const contexts = pickContexts(source.contexts, tags?.trace_id);
  if (contexts !== undefined) out.contexts = contexts;
  return out;
}
