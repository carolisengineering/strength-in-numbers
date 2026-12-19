import { describe, expect, it } from "vitest";

import type { ErrorDescription } from "./describeError";
import type { ErrorReport, ReportContext } from "./reportError";
import { REPORT_TAG_KEYS } from "./reportSources";
import { ALLOWED_WEB_EVENT_KEYS, ALLOWED_WEB_TAGS, buildWebEvent, pickWebEvent, repeatKey } from "./sentryEvent";

const ORIGIN = "https://app.example";
const RID = "0192a1b2-0000-7000-8000-00000000c0de";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const OPTS = { origin: ORIGIN, environment: "staging", release: COMMIT };

const report = (description: ErrorDescription, context: Partial<ReportContext> = {}): ErrorReport => ({
  description,
  context: { source: "workouts", op: "finish", ...context } as ReportContext,
});
const API: ErrorDescription = { kind: "unknown", status: 409, slug: "incomplete-sets", request_id: RID };
const FRAMES = [
  `at async Foo.bar (${ORIGIN}/assets/x.js:1:2)`,
  `at new Thing (${ORIGIN}/assets/y.js:3:4)`,
  `at ${ORIGIN}/assets/z.js:5:6`,
].join("\n");

const keysDeep = (value: unknown, path = ""): string[] => {
  if (value === null || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap((item) => keysDeep(item, `${path}[]`));
  return Object.entries(value).flatMap(([key, inner]) => [`${path}${key}`, ...keysDeep(inner, `${path}${key}.`)]);
};

describe("Spec 13.1 AC18 — the event for each description shape", () => {
  it("an API error gives exactly §5.1's example, less the SDK's keys", () => {
    expect(buildWebEvent(report(API), OPTS)).toEqual({
      platform: "javascript",
      level: "error",
      release: COMMIT,
      environment: "staging",
      exception: { values: [{ type: "ApiError", value: "workouts finish 409 incomplete-sets" }] },
      tags: { source: "workouts", op: "finish", kind: "unknown", status: "409", slug: "incomplete-sets", request_id: RID },
      fingerprint: ["workouts", "finish", "ApiError", "409", "incomplete-sets"],
    });
  });

  it.each([
    ["a Hevy error", { thrown: "HevyError", hevy_kind: "server" } as ErrorDescription, "HevyError"],
    ["a Zod error", { thrown: "ZodError", issue_count: 3 } as ErrorDescription, "ZodError"],
    ["an error with frames", { thrown: "TypeError", frames: FRAMES } as ErrorDescription, "TypeError"],
    ["a non-error", { thrown: "non-error" } as ErrorDescription, "non-error"],
  ])("%s: type is the thrown class and value is `source op thrown`", (_name, description, thrown) => {
    const event = buildWebEvent(report(description), OPTS);
    expect(event.exception.values[0]).toMatchObject({ type: thrown, value: `workouts finish ${thrown}` });
    for (const key of Object.keys(event)) expect(ALLOWED_WEB_EVENT_KEYS).toContain(key);
  });

  it("a Hevy error's kind and a Zod error's count are tags, as strings", () => {
    expect(buildWebEvent(report({ thrown: "HevyError", hevy_kind: "server" }), OPTS).tags).toMatchObject({ hevy_kind: "server" });
    expect(buildWebEvent(report({ thrown: "ZodError", issue_count: 3 }), OPTS).tags).toMatchObject({ issue_count: "3" });
  });
});

describe("Spec 13.1 AC21 — tags", () => {
  it("the allowed tags are the description's fields, source, op and REPORT_TAG_KEYS", () => {
    expect([...ALLOWED_WEB_TAGS].sort()).toEqual(
      [...new Set(["source", "op", "kind", "status", "slug", "request_id", "hevy_kind", "issue_count", ...REPORT_TAG_KEYS])].sort(),
    );
  });

  it("an unknown tag is dropped, not thrown", () => {
    const event = buildWebEvent(report(API, { secret: "x" } as Partial<ReportContext>), OPTS);
    expect(event.tags).not.toHaveProperty("secret");
  });

  it("a value over 100 characters, or with @, ? or %, drops that tag and keeps the rest", () => {
    for (const bad of ["a".repeat(101), "a@b", "a?b=1", "a%20b"]) {
      const event = buildWebEvent(report(API, { path: bad, reason: "json" }), OPTS);
      expect(event.tags).not.toHaveProperty("path");
      expect(event.tags).toMatchObject({ reason: "json", source: "workouts" });
    }
    const ok = buildWebEvent(report(API, { path: "a".repeat(100) }), OPTS);
    expect(ok.tags).toHaveProperty("path");
  });

  it("a context request_id never replaces the description's", () => {
    const event = buildWebEvent(report(API, { request_id: "ffffffff-ffff" }), OPTS);
    expect(event.tags?.request_id).toBe(RID);
  });
});

describe("Spec 13.1 §5.1 — frames", () => {
  it("V8 frames give filename, function, line and column, oldest first, with async and new removed", () => {
    const frames = buildWebEvent(report({ thrown: "TypeError", frames: FRAMES }), OPTS).exception.values[0]?.stacktrace?.frames;
    expect(frames).toEqual([
      { filename: `${ORIGIN}/assets/z.js`, lineno: 5, colno: 6 },
      { filename: `${ORIGIN}/assets/y.js`, function: "Thing", lineno: 3, colno: 4 },
      { filename: `${ORIGIN}/assets/x.js`, function: "Foo.bar", lineno: 1, colno: 2 },
    ]);
  });

  it("Safari frames are read too", () => {
    const description: ErrorDescription = { thrown: "TypeError", frames: `bar@${ORIGIN}/assets/x.js:1:2\n@${ORIGIN}/assets/y.js:3:4` };
    expect(buildWebEvent(report(description), OPTS).exception.values[0]?.stacktrace?.frames).toEqual([
      { filename: `${ORIGIN}/assets/y.js`, lineno: 3, colno: 4 },
      { filename: `${ORIGIN}/assets/x.js`, function: "bar", lineno: 1, colno: 2 },
    ]);
  });

  it("frames from another origin, an extension's included, or matching neither pattern are dropped (Review focus 5)", () => {
    const frames = [
      "at evil (https://other.example/a.js:1:1)",
      "at ext (chrome-extension://abcdefghijklmnop/content.js:1:1)",
      "ext@moz-extension://abc/content.js:1:1",
      "not a frame at all",
      `at keep (${ORIGIN}/assets/x.js:9:9)`,
    ].join("\n");
    const out = buildWebEvent(report({ thrown: "TypeError", frames }), OPTS).exception.values[0]?.stacktrace?.frames;
    expect(out).toEqual([{ filename: `${ORIGIN}/assets/x.js`, function: "keep", lineno: 9, colno: 9 }]);
  });

  it("with no frame left there is no stacktrace", () => {
    const event = buildWebEvent(report({ thrown: "TypeError", frames: "at evil (https://other.example/a.js:1:1)" }), OPTS);
    expect(event.exception.values[0]).not.toHaveProperty("stacktrace");
  });
});

describe("Spec 13.1 §5.1 — grouping (the owner call of 2026-12-16)", () => {
  it("an API error groups by source, op, class, status and slug", () => {
    expect(buildWebEvent(report(API), OPTS).fingerprint).toEqual(["workouts", "finish", "ApiError", "409", "incomplete-sets"]);
  });

  it("an error with frames groups by Sentry's own grouping, then source and op", () => {
    const event = buildWebEvent(report({ thrown: "TypeError", frames: FRAMES }, { source: "window", op: "error" }), OPTS);
    expect(event.fingerprint).toEqual(["{{ default }}", "window", "error"]);
  });

  it("an error whose frames were all dropped is treated as having none", () => {
    const event = buildWebEvent(report({ thrown: "TypeError", frames: "at evil (https://other.example/a.js:1:1)" }, { source: "window", op: "error" }), OPTS);
    expect(event.fingerprint).toEqual(["window", "error", "TypeError"]);
  });

  it("two CSP reports with different blocked origins group apart", () => {
    const csp = (origin: string) =>
      buildWebEvent(report({ thrown: "SecurityPolicyViolation" }, { source: "window", op: "csp", directive: "connect-src", blocked_origin: origin }), OPTS).fingerprint;
    expect(csp("https://a.example")).not.toEqual(csp("https://b.example"));
    expect(csp("https://a.example")).toEqual(["window", "csp", "SecurityPolicyViolation", "directive=connect-src", "blocked_origin=https://a.example"]);
  });
});

describe("Spec 13.1 AC22 — what makes two reports the same", () => {
  it("equal for two reports that differ only in request_id", () => {
    expect(repeatKey(report(API))).toBe(repeatKey(report({ ...API, request_id: "11111111-2222" }, { request_id: "33333333-4444" })));
  });

  it.each([
    ["op", report(API, { op: "start" })],
    ["slug", report({ ...API, slug: "other" })],
    ["frames", report({ thrown: "TypeError", frames: `at a (${ORIGIN}/assets/x.js:1:1)` })],
    ["preference", report(API, { preference: "theme" })],
    ["blocked_origin", report(API, { blocked_origin: "https://a.example" })],
  ])("different for a different %s", (_name, other) => {
    expect(repeatKey(other)).not.toBe(repeatKey(report(API)));
  });

  it("frames that differ make different keys", () => {
    const a = report({ thrown: "TypeError", frames: `at a (${ORIGIN}/assets/x.js:1:1)` });
    const b = report({ thrown: "TypeError", frames: `at a (${ORIGIN}/assets/x.js:2:1)` });
    expect(repeatKey(a)).not.toBe(repeatKey(b));
  });
});

describe("Spec 13.1 AC20 — pickWebEvent rebuilds the event from the allow-list", () => {
  const sdkEvent = {
    event_id: "a".repeat(32),
    timestamp: 1765600000.123,
    platform: "javascript",
    level: "error",
    release: COMMIT,
    environment: "staging",
    exception: { values: [{ type: "ApiError", value: "workouts finish", mechanism: { type: "generic" }, stacktrace: { frames: [{ filename: `${ORIGIN}/a.js`, function: "f", lineno: 1, colno: 2, vars: { token: "x" }, in_app: true }] } }] },
    tags: { source: "workouts", op: "finish", secret: "x" },
    fingerprint: ["workouts", "finish", "ApiError"],
    sdk: { name: "sentry.javascript.browser", version: "11.27.0", settings: { infer_ip: "never" }, integrations: ["x"] },
    debug_meta: { images: [{ type: "sourcemap", code_file: `${ORIGIN}/a.js`, debug_id: "0b7e5e1a-0000-4000-8000-000000000001", extra: "x" }] },
    user: { id: "u" },
    request: { url: "https://app.example/app/workouts/1" },
    breadcrumbs: [{ message: "click" }],
    extra: { a: 1 },
    message: "secret",
    contexts: { trace: { trace_id: "a".repeat(32), span_id: "b".repeat(16) } },
  };

  it("leaves out user, request, breadcrumbs, extra, message, all of contexts, a frame's vars and an unknown tag", () => {
    const picked = pickWebEvent(sdkEvent) as Record<string, unknown>;
    for (const key of ["user", "request", "breadcrumbs", "extra", "message", "contexts"]) expect(picked).not.toHaveProperty(key);
    const deep = keysDeep(picked);
    expect(deep).not.toContain("exception.values[].stacktrace.frames[].vars");
    expect(deep).not.toContain("exception.values[].stacktrace.frames[].in_app");
    expect(deep).not.toContain("exception.values[].mechanism");
    expect(deep).not.toContain("tags.secret");
  });

  it("keeps debug_meta's images and sdk's name, version and settings, by picking", () => {
    const picked = pickWebEvent(sdkEvent) as Record<string, unknown>;
    expect(picked.debug_meta).toEqual({ images: [{ type: "sourcemap", code_file: `${ORIGIN}/a.js`, debug_id: "0b7e5e1a-0000-4000-8000-000000000001" }] });
    expect(picked.sdk).toEqual({ name: "sentry.javascript.browser", version: "11.27.0", settings: { infer_ip: "never" } });
  });

  it("every key left is on the list, and the input is unchanged", () => {
    const before = structuredClone(sdkEvent);
    const picked = pickWebEvent(sdkEvent);
    for (const key of Object.keys(picked)) expect(ALLOWED_WEB_EVENT_KEYS).toContain(key);
    expect(sdkEvent).toEqual(before);
  });
});

describe("Spec 13.1 refresh item 1 — no contexts on a web event", () => {
  it("buildWebEvent gives no contexts, and the list doesn't allow them", () => {
    expect(buildWebEvent(report(API), OPTS)).not.toHaveProperty("contexts");
    expect(ALLOWED_WEB_EVENT_KEYS).not.toContain("contexts");
  });
});

describe("Spec 13.1 AC3 / AC4 — release and request id", () => {
  it("release is absent when undefined", () => {
    expect(buildWebEvent(report(API), { ...OPTS, release: undefined })).not.toHaveProperty("release");
  });

  it("request_id is a tag only when the description has one", () => {
    const noId: ErrorDescription = { kind: "unknown", status: 409, slug: "incomplete-sets" };
    expect(buildWebEvent(report(noId), OPTS).tags).not.toHaveProperty("request_id");
    expect(buildWebEvent(report(noId, { request_id: RID }), OPTS).tags).not.toHaveProperty("request_id");
  });
});
