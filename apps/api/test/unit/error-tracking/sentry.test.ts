import { afterEach, describe, expect, it, vi } from "vitest";

import type { ErrorTrackingConfig } from "../../../src/error-tracking/config.js";
import { ALLOWED_SERVER_EVENT_KEYS, ALLOWED_SERVER_TAGS, buildServerEvent } from "../../../src/error-tracking/event.js";
import { buildSentryClient, createSentrySender } from "../../../src/error-tracking/sentry.js";

const DSN = "https://k@o1.ingest.us.sentry.io/2";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const ON: Extract<ErrorTrackingConfig, { enabled: true }> = { enabled: true, dsn: DSN, environment: "staging", release: SHA, bootCheck: false };
const EMAIL = "leak-probe@example.com";
const TOKEN = "eyJhbGciOiJSUzI1NiJ9.canary-token.sig";

class PrismaClientKnownRequestError extends Error {
  code = "P2010";
  meta = { code: "40P01", message: `row text ${EMAIL}` };
  constructor() {
    super(`Raw query failed: ${EMAIL}`, { cause: new Error(TOKEN) });
    this.name = "PrismaClientKnownRequestError";
  }
}

interface Call {
  url: string;
  body: string;
  init: RequestInit;
}

/** A `fetch` that records each request and answers with `status` (and `headers`). */
function recordingFetch(answer: { status?: number; headers?: Record<string, string> } | "reject" | "hang" = {}) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
    const body = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    calls.push({ url: String(url), body, init });
    if (answer === "reject") throw new TypeError("fetch failed");
    if (answer === "hang") return new Promise<Response>(() => {});
    return new Response(null, { status: answer.status ?? 200, headers: answer.headers });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

/** The event item of an envelope body: header line, item header line, payload line. */
function eventOf(body: string): Record<string, unknown> {
  const lines = body.split("\n").filter((l) => l !== "");
  const index = lines.findIndex((line, i) => i > 0 && (JSON.parse(line) as { type?: string }).type === "event");
  return JSON.parse(lines[index + 1]!) as Record<string, unknown>;
}

const requestError = () =>
  buildServerEvent(
    { event: "request_error", err: new PrismaClientKnownRequestError(), route: "/v1/workouts/:id", slug: "internal" },
    { environment: "staging", release: SHA, suppressed: 0 },
  );

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Spec 13.1 AC8 — what one send puts on the wire", () => {
  it("one POST to the project's envelope endpoint, holding only allow-listed keys and no canary", async () => {
    const { calls, fetchImpl } = recordingFetch();
    const sender = createSentrySender(ON, () => {}, { fetch: fetchImpl });
    sender.send(requestError());
    await sender.flush(2000);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.startsWith("https://o1.ingest.us.sentry.io/api/2/envelope/")).toBe(true);
    expect(calls[0]!.init.method).toBe("POST");
    const event = eventOf(calls[0]!.body);
    for (const key of Object.keys(event)) expect(ALLOWED_SERVER_EVENT_KEYS).toContain(key);
    // No sampled span here, so no trace context: the SDK scope's process-wide one is dropped (final review).
    expect(Object.keys(event.contexts as object).sort()).toEqual(["runtime"]);
    expect(event.server_name).toBe("si-api");
    for (const canary of [EMAIL, TOKEN, "Raw query failed"]) expect(calls[0]!.body).not.toContain(canary);
  });

  it("final review (§7 item 2): every nested key on the wire is allow-listed, so a key the SDK adds after beforeSend fails", async () => {
    const { calls, fetchImpl } = recordingFetch();
    const sender = createSentrySender(ON, () => {}, { fetch: fetchImpl });
    sender.send(buildServerEvent(
      { event: "request_error", err: new PrismaClientKnownRequestError(), route: "/v1/workouts/:id", slug: "internal", requestId: "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", traceId: "0123456789abcdef0123456789abcdef", spanId: "0123456789abcdef" },
      { environment: "staging", release: SHA, suppressed: 2 },
    ));
    await sender.flush(2000);
    const event = eventOf(calls[0]!.body) as Record<string, Record<string, unknown>>;
    const keys = (o: unknown) => Object.keys(o as object).sort();
    // Absent today (no SDK metadata is set); if a version adds it, only its name and version may pass.
    for (const key of keys(event.sdk ?? {})) expect(["name", "version"]).toContain(key);
    for (const tag of keys(event.tags)) expect(ALLOWED_SERVER_TAGS).toContain(tag);
    expect(keys(event.contexts)).toEqual(["runtime", "trace"]);
    expect(keys(event.contexts!.runtime)).toEqual(["name", "version"]);
    expect(keys(event.contexts!.trace)).toEqual(["span_id", "trace_id"]);
    const values = (event.exception as { values: Record<string, unknown>[] }).values;
    expect(values).toHaveLength(1);
    expect(keys(values[0])).toEqual(["stacktrace", "type", "value"]);
    const frames = (values[0]!.stacktrace as { frames: Record<string, unknown>[] }).frames;
    expect(frames.length).toBeGreaterThan(0);
    for (const frame of frames) for (const key of keys(frame)) expect(["colno", "filename", "function", "lineno"]).toContain(key);
    expect(keys(values[0]!.stacktrace)).toEqual(["frames"]);
  });
});

describe("final review — an event's trace context is its own request's, or none", () => {
  const TRACE = "0123456789abcdef0123456789abcdef";
  const SPAN = "0123456789abcdef";

  it("with no trace id, the wire carries no trace context (not the process-wide one the SDK's scope holds)", async () => {
    const { calls, fetchImpl } = recordingFetch();
    const sender = createSentrySender(ON, () => {}, { fetch: fetchImpl });
    sender.send(requestError());
    sender.send(buildServerEvent({ event: "request_error", err: new Error("x"), route: "/v1/b" }, { environment: "staging", release: SHA, suppressed: 0 }));
    await sender.flush(2000);
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(eventOf(call.body).contexts).not.toHaveProperty("trace");
  });

  it("with the request's sampled ids, the wire's trace context is exactly them, matching the trace_id tag", async () => {
    const { calls, fetchImpl } = recordingFetch();
    const sender = createSentrySender(ON, () => {}, { fetch: fetchImpl });
    sender.send(buildServerEvent({ event: "request_error", err: new Error("x"), route: "/v1/a", traceId: TRACE, spanId: SPAN }, { environment: "staging", release: SHA, suppressed: 0 }));
    await sender.flush(2000);
    const event = eventOf(calls[0]!.body);
    expect((event.tags as Record<string, string>).trace_id).toBe(TRACE);
    expect((event.contexts as Record<string, unknown>).trace).toEqual({ trace_id: TRACE, span_id: SPAN });
  });
});

describe("Spec 13.1 AC3 — release and environment come from the config only", () => {
  it("are as configured", async () => {
    const { calls, fetchImpl } = recordingFetch();
    const sender = createSentrySender(ON, () => {}, { fetch: fetchImpl });
    sender.send(requestError());
    await sender.flush(2000);
    expect(eventOf(calls[0]!.body)).toMatchObject({ release: SHA, environment: "staging" });
  });

  it("with no release, none is sent, whatever the environment holds", async () => {
    vi.stubEnv("RENDER_GIT_COMMIT", SHA);
    vi.stubEnv("SENTRY_RELEASE", "from-env");
    const { calls, fetchImpl } = recordingFetch();
    const sender = createSentrySender({ ...ON, release: undefined }, () => {}, { fetch: fetchImpl });
    sender.send(buildServerEvent({ event: "sentry_boot_check" }, { environment: "staging", release: undefined, suppressed: 0 }));
    await sender.flush(2000);
    expect(eventOf(calls[0]!.body)).not.toHaveProperty("release");
    expect(calls[0]!.body).not.toContain("from-env");
    expect(calls[0]!.body).not.toContain(SHA);
  });
});

describe("Spec 13.1 §6.4 — nothing but our own events leaves", () => {
  it("a direct captureException or captureEvent makes no request at all", async () => {
    const { calls, fetchImpl } = recordingFetch();
    const client = buildSentryClient(ON, () => {}, { fetch: fetchImpl });
    client.captureException(new Error(`direct ${EMAIL}`));
    client.captureEvent({ message: "direct" });
    client.captureEvent(requestError());
    await client.flush(2000);
    expect(calls).toEqual([]);
  });
});

describe("Spec 13.1 AC12 — a client with nothing automatic in it", () => {
  it("has no integrations, no tracing options and every data category off", () => {
    vi.stubEnv("SENTRY_TRACES_SAMPLE_RATE", "1");
    const options = buildSentryClient(ON, () => {}, { fetch: recordingFetch().fetchImpl }).getOptions();
    expect(options.integrations).toEqual([]);
    expect(options.tracesSampleRate).toBeUndefined();
    expect(options.tracesSampler).toBeUndefined();
    expect(options.sendClientReports).toBe(false);
    const collected = JSON.stringify(options.dataCollection, (_key, value: unknown) => (Array.isArray(value) && value.length === 0 ? false : value));
    expect(collected).not.toMatch(/true/);
    expect(options.dataCollection?.frameContextLines).toBe(0);
  });
});

describe("Spec 13.1 AC10 — a failed send is reported, and Sentry's limits are honored", () => {
  it.each([
    ["a rejected fetch", "reject" as const, 1],
    ["a 429", { status: 429 }, 1],
    ["a 500", { status: 500 }, 1],
    ["a 200", { status: 200 }, 0],
  ])("%s", async (_name, answer, failures) => {
    const onSendFailed = vi.fn();
    const sender = createSentrySender(ON, onSendFailed, { fetch: recordingFetch(answer).fetchImpl });
    sender.send(requestError());
    await sender.flush(2000);
    expect(onSendFailed).toHaveBeenCalledTimes(failures);
  });

  it("after a 429 with retry-after, the next send makes no request", async () => {
    const { calls, fetchImpl } = recordingFetch({ status: 429, headers: { "retry-after": "60" } });
    const sender = createSentrySender(ON, () => {}, { fetch: fetchImpl });
    sender.send(requestError());
    await sender.flush(2000);
    sender.send(requestError());
    await sender.flush(2000);
    expect(calls).toHaveLength(1);
  });

  it("a fetch that never answers is aborted after 10 s", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const { calls, fetchImpl } = recordingFetch("hang");
    const sender = createSentrySender(ON, () => {}, { fetch: fetchImpl });
    sender.send(requestError());
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(timeout).toHaveBeenCalledWith(10_000);
    expect(calls[0]!.init.signal).toBe(timeout.mock.results[0]!.value);
  });
});
