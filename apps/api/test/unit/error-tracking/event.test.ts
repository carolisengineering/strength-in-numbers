import { describe, expect, it } from "vitest";

import {
  ALLOWED_SERVER_EVENT_KEYS,
  ALLOWED_SERVER_TAGS,
  buildServerEvent,
  fingerprintOf,
  pickServerEvent,
  type CaptureInput,
} from "../../../src/error-tracking/event.js";

const EMAIL = "leak-probe@example.com";
const TOKEN = "eyJhbGciOiJSUzI1NiJ9.canary-token.sig";
const UUID = "6f1c2b9e-4a5d-4c3e-9b1a-2f3e4d5c6b7a";
const TRACE = "0af7651916cd43dd8448eb211c80319c";

/** Mimics `@prisma/client`'s known-request error for a raw query, as `process-fatal.test.ts` does. */
class PrismaClientKnownRequestError extends Error {
  code = "P2010";
  clientVersion = "6.19.3";
  meta = { code: "40P01", message: `row text ${EMAIL}` };
  constructor() {
    super(`Raw query failed: row text ${EMAIL}`, { cause: new Error(`token ${TOKEN}`) });
    this.name = "PrismaClientKnownRequestError";
  }
}

const OPTS = { environment: "production", release: "0123456789abcdef0123456789abcdef01234567", suppressed: 0 };

const requestError = (over: Partial<CaptureInput> = {}): CaptureInput => ({
  event: "request_error",
  err: new PrismaClientKnownRequestError(),
  route: "/v1/workouts/:id/finish",
  slug: "internal",
  requestId: UUID,
  traceId: TRACE,
  ...over,
});

/** An error whose stack is exactly `lines` under its header. */
function withStack(lines: string[], message = "boom"): Error {
  const err = new Error(message);
  err.stack = [`Error: ${message}`, ...lines.map((l) => `    ${l}`)].join("\n");
  return err;
}

describe("Spec 13.1 AC8 — the event holds only allow-listed, safe fields", () => {
  it("a Prisma raw-query failure with an email and a token leaves neither in the event", () => {
    const event = buildServerEvent(requestError(), OPTS);
    const text = JSON.stringify(event);
    expect(text).not.toContain(EMAIL);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain("Raw query failed");
    for (const key of Object.keys(event)) expect(ALLOWED_SERVER_EVENT_KEYS).toContain(key);
    for (const tag of Object.keys(event.tags)) expect(ALLOWED_SERVER_TAGS).toContain(tag);
  });

  it("request_error has §5.2's shape", () => {
    const { exception, ...rest } = buildServerEvent(requestError(), OPTS);
    expect(rest).toEqual({
      platform: "node",
      level: "error",
      release: OPTS.release,
      environment: "production",
      server_name: "si-api",
      tags: {
        event: "request_error",
        error_class: "PrismaClientKnownRequestError",
        code: "P2010",
        sqlstate: "40P01",
        route: "/v1/workouts/:id/finish",
        slug: "internal",
        request_id: UUID,
        trace_id: TRACE,
      },
      fingerprint: ["request_error", "PrismaClientKnownRequestError", "P2010", "40P01", "/v1/workouts/:id/finish"],
    });
    expect(exception.values).toHaveLength(1);
    expect(exception.values[0]).toMatchObject({ type: "PrismaClientKnownRequestError", value: "request_error" });
  });

  it("pickServerEvent builds a new object from the lists and leaves its input alone", () => {
    const input = {
      event_id: "a".repeat(32),
      timestamp: 1,
      platform: "node",
      level: "error",
      server_name: "si-api",
      user: { email: EMAIL },
      request: { url: "https://x/v1/workouts/1" },
      extra: { a: 1 },
      breadcrumbs: [{ message: "x" }],
      message: "free text",
      contexts: { trace: { trace_id: TRACE, span_id: "b".repeat(16) }, runtime: { name: "node", version: "v22" }, os: { name: "Linux" } },
      tags: { event: "request_error", email: EMAIL, trace_id: TRACE },
      exception: { values: [{ type: "Error", value: "request_error", mechanism: { type: "generic" }, stacktrace: { frames: [{ filename: "/a.js", lineno: 1, vars: { x: 1 } }] } }] },
      sdk: { name: "sentry.javascript.core", version: "11.27.0", packages: [{ name: "x" }] },
      fingerprint: ["request_error"],
    };
    const before = structuredClone(input);
    const picked = pickServerEvent(input) as Record<string, unknown>;
    expect(input).toEqual(before);
    for (const key of ["user", "request", "extra", "breadcrumbs", "message"]) expect(picked).not.toHaveProperty(key);
    expect(picked.contexts).toEqual({ trace: { trace_id: TRACE, span_id: "b".repeat(16) }, runtime: { name: "node", version: "v22" } });
    expect(picked.tags).toEqual({ event: "request_error", trace_id: TRACE });
    expect(picked.exception).toEqual({ values: [{ type: "Error", value: "request_error", stacktrace: { frames: [{ filename: "/a.js", lineno: 1 }] } }] });
    expect(picked.sdk).toEqual({ name: "sentry.javascript.core", version: "11.27.0" });
    expect(JSON.stringify(picked)).not.toContain(EMAIL);
  });

  it("final review: a trace context that isn't the event's own (no matching trace_id tag) is dropped", () => {
    const scopeTrace = { trace_id: "c".repeat(32), span_id: "d".repeat(16) };
    const without = pickServerEvent({ tags: { event: "request_error" }, contexts: { trace: scopeTrace, runtime: { name: "node", version: "v22" } } }) as Record<string, unknown>;
    expect(without.contexts).toEqual({ runtime: { name: "node", version: "v22" } });
    const other = pickServerEvent({ tags: { event: "request_error", trace_id: TRACE }, contexts: { trace: scopeTrace } }) as Record<string, unknown>;
    expect(other.contexts).toEqual({});
  });
});

describe("Spec 13.1 AC9 — frames come from callFrames only", () => {
  it("are parsed oldest first, async and anonymous frames included", () => {
    const err = withStack(["at inner (/app/y.js:7:1)", "at async Foo.bar (file:///app/x.js:3:9)", "at /app/x.js:3:9"]);
    const frames = buildServerEvent({ event: "request_error", err }, OPTS).exception.values[0]!.stacktrace!.frames;
    expect(frames).toEqual([
      { filename: "/app/x.js", lineno: 3, colno: 9 },
      { filename: "/app/x.js", function: "Foo.bar", lineno: 3, colno: 9 },
      { filename: "/app/y.js", function: "inner", lineno: 7, colno: 1 },
    ]);
  });

  it("a forged frame in the message adds no frame", () => {
    const err = new Error("first\nat evil (https://x/a.js:1:1)");
    const frames = buildServerEvent({ event: "request_error", err }, OPTS).exception.values[0]!.stacktrace?.frames ?? [];
    expect(JSON.stringify(frames)).not.toContain("evil");
    expect(JSON.stringify(frames)).not.toContain("https://x/a.js");
  });

  it("keeps at most 30 frames, and an error with no stack has no stacktrace", () => {
    const err = withStack(Array.from({ length: 40 }, (_, i) => `at f${i} (/app/x.js:${i + 1}:1)`));
    expect(buildServerEvent({ event: "request_error", err }, OPTS).exception.values[0]!.stacktrace!.frames).toHaveLength(30);
    const bare = new Error("x");
    bare.stack = undefined;
    expect(buildServerEvent({ event: "request_error", err: bare }, OPTS).exception.values[0]).not.toHaveProperty("stacktrace");
  });
});

describe("Spec 13.1 §5.2 — level, title and class", () => {
  it.each([
    ["process_fatal", "fatal"],
    ["startup_failed", "fatal"],
    ["sentry_boot_check", "info"],
    ["request_error", "error"],
    ["rls_violation", "error"],
  ] as const)("%s is %s", (event, level) => {
    expect(buildServerEvent({ event }, OPTS).level).toBe(level);
  });

  it("with no err, the exception's type and value are the event name", () => {
    const event = buildServerEvent({ event: "sentry_boot_check" }, OPTS);
    expect(event.exception.values[0]).toEqual({ type: "sentry_boot_check", value: "sentry_boot_check" });
    expect(event.tags).toEqual({ event: "sentry_boot_check" });
  });

  it("a class name that isn't plain letters, at most 40, is Error; a thrown string is String, never its text", () => {
    class Odd extends Error {}
    Object.defineProperty(Odd, "name", { value: "Odd$Name" });
    expect(buildServerEvent({ event: "request_error", err: new Odd("x") }, OPTS).tags.error_class).toBe("Error");
    const long = class extends Error {};
    Object.defineProperty(long, "name", { value: "A".repeat(41) });
    expect(buildServerEvent({ event: "request_error", err: new long("x") }, OPTS).tags.error_class).toBe("Error");
    const thrown = buildServerEvent({ event: "process_fatal", err: `secret ${EMAIL}`, origin: "unhandledRejection" }, OPTS);
    expect(thrown.tags.error_class).toBe("String");
    expect(thrown.exception.values[0]!.type).toBe("String");
    expect(JSON.stringify(thrown)).not.toContain(EMAIL);
  });

  it("the given sqlstate wins over the error's own", () => {
    expect(buildServerEvent(requestError({ event: "rls_violation", sqlstate: "42501" }), OPTS).tags.sqlstate).toBe("42501");
  });
});

describe("Spec 13.1 AC3, AC4 — release and the linking tags", () => {
  it("leaves release out, not empty, when there is none", () => {
    expect(buildServerEvent(requestError(), { ...OPTS, release: undefined })).not.toHaveProperty("release");
  });

  it("tags request_id only in the web's own shape (Review focus 2)", () => {
    expect(buildServerEvent(requestError(), OPTS).tags.request_id).toBe(UUID);
    for (const requestId of ["a.b.c", "a".repeat(65), "abcdefg"]) {
      expect(buildServerEvent(requestError({ requestId }), OPTS).tags, requestId).not.toHaveProperty("request_id");
    }
    expect(buildServerEvent(requestError({ requestId: "a".repeat(64) }), OPTS).tags.request_id).toBe("a".repeat(64));
  });

  it("tags trace_id only for 32 lowercase hex", () => {
    for (const traceId of [TRACE.toUpperCase(), TRACE.slice(1), "z".repeat(32)]) {
      expect(buildServerEvent(requestError({ traceId }), OPTS).tags, traceId).not.toHaveProperty("trace_id");
    }
  });

  it("tags suppressed only above 0, and every tag value is a string", () => {
    expect(buildServerEvent(requestError(), OPTS).tags).not.toHaveProperty("suppressed");
    const event = buildServerEvent(requestError({ origin: "startup" }), { ...OPTS, suppressed: 3 });
    expect(event.tags.suppressed).toBe("3");
    expect(event.tags.origin).toBe("startup");
    for (const value of Object.values(event.tags)) expect(typeof value).toBe("string");
  });
});

describe("Spec 13.1 AC11 — the fingerprint", () => {
  it("is event, error_class, code, sqlstate and route, with \"\" for a missing part", () => {
    expect(fingerprintOf(requestError())).toEqual(["request_error", "PrismaClientKnownRequestError", "P2010", "40P01", "/v1/workouts/:id/finish"]);
    expect(fingerprintOf({ event: "request_error", err: new TypeError("x"), route: null })).toEqual(["request_error", "TypeError", "", "", ""]);
  });
});
