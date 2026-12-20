import type { BrowserClient } from "@sentry/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real seam: these tests drive `reportError` itself, with the real sender installed.
vi.unmock("./reportError");

import { ApiError, PROBLEM_BASE } from "../api/problem";
import { HevyError } from "../features/hevy/client/hevyErrors";
import { HOSTILE_ERRORS } from "../test/hostileErrors";
import type { ErrorReport } from "./reportError";
import { installSender, reportError } from "./reportError";
import { createSentrySender } from "./sentryClient";
import { ALLOWED_WEB_EVENT_KEYS, ALLOWED_WEB_TAGS } from "./sentryEvent";

const ORIGIN = "https://app.example";
const INGEST = "https://o4512625145413632.ingest.us.sentry.io";
const DSN = `https://abc123def456@o4512625145413632.ingest.us.sentry.io/4512625760665600`;
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const RID = "0192a1b2-0000-7000-8000-00000000c0de";
const CONFIG = { VITE_APP_ENV: "staging", VITE_SENTRY_DSN: DSN } as const;

type FetchArgs = [input: RequestInfo | URL, init?: RequestInit];
const okFetch = () => vi.fn<(...args: FetchArgs) => Promise<Response>>(async () => new Response("{}", { status: 200 }));

const bodyText = (init: RequestInit | undefined): string => {
  const body = init?.body;
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  return String(body);
};

/** The event of each request: the item after the envelope header whose type is `event`. */
function eventsOf(fetchMock: ReturnType<typeof okFetch>): Record<string, unknown>[] {
  return fetchMock.mock.calls.flatMap(([, init]) => {
    const lines = bodyText(init).split("\n");
    const out: Record<string, unknown>[] = [];
    for (let i = 1; i < lines.length - 1; i++) {
      const header = JSON.parse(lines[i] ?? "{}") as { type?: string };
      if (header.type === "event") out.push(JSON.parse(lines[i + 1] ?? "{}") as Record<string, unknown>);
    }
    return out;
  });
}

const sender = (fetchMock: ReturnType<typeof okFetch>, deps: { commit?: string; onClient?: (c: BrowserClient) => void } = {}) => {
  const send = createSentrySender(CONFIG, { fetch: fetchMock as unknown as typeof fetch, origin: ORIGIN, commit: COMMIT, ...deps });
  if (send === null) throw new Error("expected a sender");
  return send;
};

const apiReport = (slug = "incomplete-sets", op = "finish"): ErrorReport => ({
  description: { kind: "unknown", status: 409, slug, request_id: RID },
  context: { source: "workouts", op },
});

afterEach(() => {
  installSender(null);
  vi.restoreAllMocks();
});

describe("Spec 13.1 AC2 — off unless configured", () => {
  it.each([
    ["no DSN", { VITE_APP_ENV: "staging" }],
    ["a blank DSN (the rollback value)", { VITE_APP_ENV: "staging", VITE_SENTRY_DSN: "" }],
    ["local, with a good DSN", { VITE_APP_ENV: "local", VITE_SENTRY_DSN: DSN }],
  ] as const)("%s: null, no warning, no request", (_name, config) => {
    const warn = vi.spyOn(console, "warn");
    const fetchMock = okFetch();
    expect(createSentrySender(config, { fetch: fetchMock as unknown as typeof fetch })).toBeNull();
    expect(warn).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["one that doesn't parse", "not a dsn"],
    ["an http: one", "http://abc123@o1.ingest.us.sentry.io/1"],
    ["another region's host", "https://abc123@o1.ingest.de.sentry.io/1"],
    ["a key Sentry refuses (a hyphen)", "https://ab-cd@o1.ingest.us.sentry.io/1"],
    ["a key Sentry refuses (an escape)", "https://k%21@o1.ingest.us.sentry.io/1"],
    ["a secret part", "https://k:secret@o1.ingest.us.sentry.io/1"],
    ["no project id", "https://abc123@o1.ingest.us.sentry.io/"],
  ])("a DSN that is %s: null and one warning naming the variable, not its value", (_name, dsn) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error");
    expect(createSentrySender({ VITE_APP_ENV: "staging", VITE_SENTRY_DSN: dsn })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    const line = warn.mock.calls.flat().map(String).join(" ");
    expect(line).toContain("VITE_SENTRY_DSN");
    expect(line).not.toContain(dsn);
    expect(line).not.toContain("secret");
    expect(error).not.toHaveBeenCalled();
  });
});

describe("Spec 13.1 AC3 — the release is the deployed commit, or absent", () => {
  it("a 40-hex commit is the release", () => {
    const fetchMock = okFetch();
    sender(fetchMock)(apiReport());
    expect(eventsOf(fetchMock)[0]?.release).toBe(COMMIT);
  });

  it.each([["dev"], ["0123456"], [undefined]])("commit %s gives no release anywhere, even with window.SENTRY_RELEASE set", (commit) => {
    (window as { SENTRY_RELEASE?: unknown }).SENTRY_RELEASE = { id: "CANARY-RELEASE" };
    try {
      const fetchMock = okFetch();
      const send = createSentrySender(CONFIG, { fetch: fetchMock as unknown as typeof fetch, origin: ORIGIN, ...(commit === undefined ? { commit: "" } : { commit }) });
      send?.(apiReport());
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const body = bodyText(fetchMock.mock.calls[0]?.[1]);
      expect(body).not.toContain('"release"');
      expect(body).not.toContain("CANARY-RELEASE");
    } finally {
      delete (window as { SENTRY_RELEASE?: unknown }).SENTRY_RELEASE;
    }
  });
});

describe("Spec 13.1 AC17 — the client's options", () => {
  it("no integrations, every error sent, no tracing, no tunnel, every data category off", () => {
    let client: BrowserClient | undefined;
    sender(okFetch(), { onClient: (c) => (client = c) });
    const options = client?.getOptions() as unknown as Record<string, unknown>;
    expect(options.integrations).toEqual([]);
    expect(options.sampleRate).toBe(1);
    expect(options.sendClientReports).toBe(false);
    expect(options.attachStacktrace).toBe(false);
    for (const key of ["tracesSampleRate", "tracesSampler", "tunnel", "replaysSessionSampleRate", "replaysOnErrorSampleRate", "sendDefaultPii", "debug"]) {
      expect(options[key], key).toBeUndefined();
    }
    expect(options.dataCollection).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: { request: false, response: false },
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      frameContextLines: 0,
    });
    expect(Object.keys(options).sort()).toEqual(RESOLVED_OPTION_KEYS);
  });
});

/**
 * Every key the resolved options carry: the ones we set, and the SDK's own defaults, each checked in the test above or
 * here: `_metadata` (the SDK's name), `transportOptions`, `parentSpanIsAlwaysRootSpan` (tracing is off),
 * `attachStacktrace` (set false) and `tunnel` (undefined).
 */
const RESOLVED_OPTION_KEYS = [
  "_metadata",
  "attachStacktrace",
  "parentSpanIsAlwaysRootSpan",
  "transportOptions",
  "tunnel",
  "beforeSend",
  "dataCollection",
  "dsn",
  "environment",
  "integrations",
  "release",
  "sampleRate",
  "sendClientReports",
  "stackParser",
  "traceLifecycle",
  "transport",
].sort();

const DESCRIPTION_SHAPES: Array<[string, unknown]> = [
  ["an ApiError", new ApiError({ status: 409, type: `${PROBLEM_BASE}incomplete-sets`, title: "x", requestId: RID })],
  ["a HevyError", new HevyError("server")],
  ["a ZodError", Object.assign(new Error("x"), { name: "ZodError", issues: [{}, {}] })],
  ["an Error with frames", (() => { const e = new TypeError("x"); e.stack = `TypeError: x\n    at f (${ORIGIN}/assets/index-abc.js:1:2)`; return e; })()],
  ["a non-error", "just a string"],
];

describe("Spec 13.1 AC18 — what leaves, for each description shape", () => {
  it.each(DESCRIPTION_SHAPES)("%s: only allowed keys, sdk.settings infer_ip never, no contexts", (_name, error) => {
    const fetchMock = okFetch();
    installSender(sender(fetchMock));
    reportError(error, { source: "workouts", op: "finish", reason: "json" });
    const [event] = eventsOf(fetchMock);
    expect(event).toBeDefined();
    for (const key of Object.keys(event ?? {})) expect(ALLOWED_WEB_EVENT_KEYS).toContain(key);
    expect((event?.sdk as { settings?: unknown }).settings).toEqual({ infer_ip: "never" });
    expect(event).not.toHaveProperty("contexts");
    for (const key of ["request", "user", "breadcrumbs", "extra", "message"]) expect(event).not.toHaveProperty(key);
  });

  it("refresh item 2: every nested key on the wire is on a list", () => {
    const fetchMock = okFetch();
    installSender(sender(fetchMock));
    reportError(DESCRIPTION_SHAPES[3]?.[1], { source: "window", op: "error" });
    const [event] = eventsOf(fetchMock);
    if (event === undefined) throw new Error("no event sent");
    expectNestedKeysAllowed(event);
  });

  it.each([
    ["a setting", (sdk: Record<string, unknown>) => (sdk.settings = { ...(sdk.settings as object), canary: 1 })],
    ["an integration", (sdk: Record<string, unknown>) => (sdk.integrations = ["Canary"])],
    ["a package field", (sdk: Record<string, unknown>) => (sdk.packages = [{ name: "npm:@sentry/browser", version: "11.27.0", canary: 1 }])],
  ])("refresh item 2: the check catches %s the client's SDK metadata adds after beforeSend", (_name, add) => {
    // The envelope copies `sdk`'s name, version, integrations, packages and settings from the client's own metadata
    // after `beforeSend`, so only this wire check can see them. Add one and the check must fail.
    let client: BrowserClient | undefined;
    const fetchMock = okFetch();
    installSender(sender(fetchMock, { onClient: (c) => (client = c) }));
    const metadata = (client?.getOptions() as { _metadata?: { sdk?: Record<string, unknown> } })._metadata;
    if (metadata?.sdk === undefined) throw new Error("no SDK metadata to extend");
    add(metadata.sdk);
    reportError(DESCRIPTION_SHAPES[3]?.[1], { source: "window", op: "error" });
    const [event] = eventsOf(fetchMock);
    if (event === undefined) throw new Error("no event sent");
    expect(() => expectNestedKeysAllowed(event)).toThrow();
  });
});

describe("Spec 13.1 AC18 — the envelope's own headers", () => {
  it("the envelope header is only event_id, sdk {name, version} and sent_at; each item header only its type", () => {
    const fetchMock = okFetch();
    installSender(sender(fetchMock));
    reportError(DESCRIPTION_SHAPES[3]?.[1], { source: "window", op: "error" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expectEnvelopeHeadersAllowed(bodyText(fetchMock.mock.calls[0]?.[1]));
  });

  it.each([
    ["a trace header (the dynamic sampling context)", { event_id: "e", sent_at: "t", sdk: { name: "n", version: "v" }, trace: { trace_id: "x" } }],
    ["a dsn header (a tunnel)", { event_id: "e", sent_at: "t", sdk: { name: "n", version: "v" }, dsn: "https://k@o1.ingest.us.sentry.io/1" }],
    ["an sdk header with packages", { event_id: "e", sent_at: "t", sdk: { name: "n", version: "v", packages: [] } }],
  ])("the check catches %s", (_name, header) => {
    const body = `${JSON.stringify(header)}\n${JSON.stringify({ type: "event" })}\n{}`;
    expect(() => expectEnvelopeHeadersAllowed(body)).toThrow();
  });
});

/** An envelope is a header line, then a header line and a payload line per item. */
function expectEnvelopeHeadersAllowed(body: string): void {
  const lines = body.split("\n").filter((line) => line !== "");
  const header = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
  expect(Object.keys(header).sort()).toEqual(["event_id", "sdk", "sent_at"]);
  expect(Object.keys(header.sdk as object).sort()).toEqual(["name", "version"]);
  for (let i = 1; i < lines.length; i += 2) {
    expect(Object.keys(JSON.parse(lines[i] ?? "{}") as object).sort()).toEqual(["type"]);
  }
}

/** The keys allowed inside each nested object of an event, as the browser SDK 11.27.0 sends it. */
function expectNestedKeysAllowed(event: Record<string, unknown>): void {
  const keys = (value: unknown) => Object.keys(value as object).sort();
  const sdk = event.sdk as Record<string, unknown>;
  expect(keys(sdk).every((k) => SDK_KEYS.includes(k)), `sdk keys: ${keys(sdk).join(", ")}`).toBe(true);
  expect(keys(sdk.settings)).toEqual(["infer_ip"]);
  if ("packages" in sdk) expect(sdk.packages).toEqual([{ name: "npm:@sentry/browser", version: sdk.version }]);
  if ("integrations" in sdk) expect(sdk.integrations).toEqual([]);
  for (const tag of keys(event.tags)) expect(ALLOWED_WEB_TAGS).toContain(tag);
  const values = (event.exception as { values: unknown[] }).values;
  for (const value of values) {
    expect(keys(value).every((k) => ["stacktrace", "type", "value"].includes(k))).toBe(true);
    const stacktrace = (value as { stacktrace?: unknown }).stacktrace;
    if (stacktrace === undefined) continue;
    expect(keys(stacktrace)).toEqual(["frames"]);
    for (const frame of (stacktrace as { frames: unknown[] }).frames) {
      expect(keys(frame).every((k) => ["colno", "filename", "function", "lineno"].includes(k)), keys(frame).join(", ")).toBe(true);
    }
  }
  if ("debug_meta" in event) {
    expect(keys(event.debug_meta)).toEqual(["images"]);
    for (const image of (event.debug_meta as { images: unknown[] }).images) expect(keys(image)).toEqual(["code_file", "debug_id", "type"]);
  }
}
const SDK_KEYS = ["integrations", "name", "packages", "settings", "version"];

describe("Spec 13.1 AC19 — no canary leaves, end to end", () => {
  it.each(HOSTILE_ERRORS.map((h) => [h.name, h] as const))("%s", (_name, hostile) => {
    const fetchMock = okFetch();
    installSender(sender(fetchMock));
    reportError(hostile.make(), { source: "workouts", op: "finish" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [input, init] = fetchMock.mock.calls[0] ?? [];
    const sent = `${String(input)}\n${bodyText(init)}\n${JSON.stringify(init?.headers ?? {})}`;
    for (const canary of hostile.canaries) expect(sent).not.toContain(canary);
  });
});

describe("Spec 13.1 AC20 — nothing but the app's own events", () => {
  it("captureException, captureMessage and captureEvent on the client send nothing", async () => {
    let client: BrowserClient | undefined;
    const fetchMock = okFetch();
    sender(fetchMock, { onClient: (c) => (client = c) });
    client?.captureException(new Error("x"));
    client?.captureMessage("y");
    client?.captureEvent({ message: "z" });
    await client?.flush(1000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the SDK's own internal-error event, which skips beforeSend, is stopped at the transport", async () => {
    // When its pipeline throws, the client captures the reason with `{ __sentry__: true }`, and that event skips the
    // event processors and `beforeSend` alike; only the transport gate is left to stop it.
    let client: BrowserClient | undefined;
    const fetchMock = okFetch();
    sender(fetchMock, { onClient: (c) => (client = c) });
    client?.captureException(new Error("internal canary"), { data: { __sentry__: true } });
    await client?.flush(1000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the app's own event still leaves once the transport gate is in place", async () => {
    let client: BrowserClient | undefined;
    const fetchMock = okFetch();
    const send = sender(fetchMock, { onClient: (c) => (client = c) });
    send(apiReport());
    await client?.flush(1000);
    expect(eventsOf(fetchMock)).toHaveLength(1);
  });
});

describe("Spec 13.1 AC22 — repeats and the cap, per page load", () => {
  it("the same report twice sends once, ignoring the request id", () => {
    const fetchMock = okFetch();
    const send = sender(fetchMock);
    send(apiReport());
    send({ ...apiReport(), description: { kind: "unknown", status: 409, slug: "incomplete-sets", request_id: "11111111-2222" } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("21 distinct reports send 20, and a repeat doesn't use one up", () => {
    const fetchMock = okFetch();
    const send = sender(fetchMock);
    send(apiReport("slug-0"));
    send(apiReport("slug-0"));
    for (let i = 1; i <= 20; i++) send(apiReport(`slug-${i}`));
    expect(fetchMock).toHaveBeenCalledTimes(20);
    expect(eventsOf(fetchMock).at(-1)?.tags).toMatchObject({ slug: "slug-19" });
  });
});

describe("Spec 13.1 AC23 — no CSP loop (Review focus 2)", () => {
  const csp = (blocked: string): ErrorReport => ({
    description: { thrown: "SecurityPolicyViolation" },
    context: { source: "window", op: "csp", directive: "connect-src", blocked_origin: blocked },
  });

  it("a CSP report naming the ingest origin is dropped; one naming another origin is sent", () => {
    const fetchMock = okFetch();
    const send = sender(fetchMock);
    send(csp(INGEST));
    expect(fetchMock).not.toHaveBeenCalled();
    send(csp("https://other.example"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("Spec 13.1 Review focus 1 — a failed request is the end of it", () => {
  let rejections: unknown[];
  const onRejection = (reason: unknown) => rejections.push(reason);
  beforeEach(() => {
    rejections = [];
    process.on("unhandledRejection", onRejection);
  });
  afterEach(() => {
    process.off("unhandledRejection", onRejection);
  });

  it.each([
    ["a fetch that rejects", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["a fetch that throws at once", () => { throw new TypeError("blocked"); }],
    ["a 429", () => Promise.resolve(new Response("", { status: 429 }))],
  ])("%s: returns normally, logs nothing, no rejection, no second report", async (_name, impl) => {
    const consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));
    let client: BrowserClient | undefined;
    const fetchMock = vi.fn(impl as (...args: FetchArgs) => Promise<Response>);
    const send = createSentrySender(CONFIG, { fetch: fetchMock as unknown as typeof fetch, origin: ORIGIN, commit: COMMIT, onClient: (c) => (client = c) });
    const reportSpy = vi.fn();
    installSender(reportSpy);
    expect(() => send?.(apiReport())).not.toThrow();
    await client?.flush(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
    expect(rejections).toEqual([]);
    expect(reportSpy).not.toHaveBeenCalled();
  });

  it("after a 429 with retry-after: 60, the next report makes no request", async () => {
    let client: BrowserClient | undefined;
    const fetchMock = vi.fn<(...args: FetchArgs) => Promise<Response>>(async () => new Response("", { status: 429, headers: { "retry-after": "60" } }));
    const send = createSentrySender(CONFIG, { fetch: fetchMock as unknown as typeof fetch, origin: ORIGIN, commit: COMMIT, onClient: (c) => (client = c) });
    send?.(apiReport("first"));
    await client?.flush(1000);
    send?.(apiReport("second"));
    await client?.flush(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("Spec 13.1 AC24 — a request is keepalive while the browser's quota has room, never sends a referrer, and starts before send returns", () => {
  it("fetch is called by the time the sender returns, with keepalive and no-referrer", () => {
    const fetchMock = okFetch();
    sender(fetchMock)(apiReport());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [input, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(input).startsWith(`${INGEST}/api/4512625760665600/envelope/`)).toBe(true);
    expect(init).toMatchObject({ keepalive: true, referrerPolicy: "no-referrer" });
  });

  it("minor 1344: with 14 requests still in flight, the 15th goes without keepalive (the SDK's rule), so the browser's quota can't refuse it", () => {
    // Held open for the whole test: each request stays in flight, as on a slow network during a burst.
    const heldFetch = vi.fn<(...args: FetchArgs) => Promise<Response>>(() => new Promise<Response>(() => {}));
    const send = sender(heldFetch as unknown as ReturnType<typeof okFetch>);
    for (let i = 1; i <= 15; i++) send(apiReport(`slug-${i}`));
    expect(heldFetch).toHaveBeenCalledTimes(15);
    const keepalives = heldFetch.mock.calls.map(([, init]) => init?.keepalive);
    expect(keepalives.slice(0, 14)).toEqual(Array(14).fill(true));
    expect(keepalives[14]).toBe(false);
    for (const [, init] of heldFetch.mock.calls) expect(init?.referrerPolicy).toBe("no-referrer");
  });
});

describe("Spec 13.1 AC30 / AC35 — debug ids reach the event", () => {
  const CHUNK = `${ORIGIN}/assets/index-abc123.js`;
  const DEBUG_ID = "0b7e0c3a-1f2d-4c5e-9a8b-7c6d5e4f3a2b";
  type DebugIdGlobal = { _sentryDebugIds?: Record<string, string> };

  afterEach(() => {
    delete (globalThis as DebugIdGlobal)._sentryDebugIds;
  });

  it("an error from a chunk the build gave a debug id names that id in debug_meta, and nothing else is added", () => {
    // What the build plugin's snippet writes at the top of each chunk: the stack of an Error made there, keyed to the id.
    (globalThis as DebugIdGlobal)._sentryDebugIds = { [`Error\n    at ${CHUNK}:1:120`]: DEBUG_ID };
    const fetchMock = okFetch();
    installSender(sender(fetchMock));
    const error = new TypeError("x");
    error.stack = `TypeError: x\n    at theme (${CHUNK}:1:4567)\n    at save (${CHUNK}:1:890)`;
    reportError(error, { source: "device-preference", op: "write", preference: "theme" });
    const [event] = eventsOf(fetchMock);
    if (event === undefined) throw new Error("no event sent");
    expect(event.debug_meta).toEqual({ images: [{ type: "sourcemap", code_file: CHUNK, debug_id: DEBUG_ID }] });
    expectNestedKeysAllowed(event);
  });

  it("an error from no chunk with an id carries no debug_meta images", () => {
    // The SDK caches its filename-to-id map until the number of keys changes (a page's keys only grow), so this test
    // seeds two keys to have the map built afresh after the test above.
    (globalThis as DebugIdGlobal)._sentryDebugIds = {
      [`Error\n    at ${ORIGIN}/assets/other-def456.js:1:120`]: DEBUG_ID,
      [`Error\n    at ${ORIGIN}/assets/vendor-0a1b2c.js:1:80`]: "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f",
    };
    const fetchMock = okFetch();
    installSender(sender(fetchMock));
    const error = new TypeError("x");
    error.stack = `TypeError: x\n    at theme (${CHUNK}:1:4567)`;
    reportError(error, { source: "device-preference", op: "write", preference: "theme" });
    const [event] = eventsOf(fetchMock);
    if (event === undefined) throw new Error("no event sent");
    expect((event.debug_meta as { images?: unknown[] } | undefined)?.images ?? []).toEqual([]);
  });
});
