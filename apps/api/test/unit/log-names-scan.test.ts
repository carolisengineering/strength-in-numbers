// apps/api/test/unit/log-names-scan.test.ts
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { logCallsIn, missedLevelCalls, type LogCall } from "../../scripts/lib/log-calls.js";
import { rel, srcFiles } from "./helpers/ts-program.js";

const one = (code: string): LogCall => {
  const calls = logCallsIn("src/x.ts", code);
  expect(calls).toHaveLength(1);
  return calls[0]!;
};

describe("refactor 2 PR 2 — the log-call reader", () => {
  it("reads a request logger's level, keys and literal message", () => {
    expect(one(`request.log.info({ a_b: 1, cD: 2 }, "x_y");`)).toEqual({
      path: "src/x.ts",
      line: 1,
      receiver: "request",
      level: "info",
      keys: ["a_b", "cD"],
      message: { kind: "literal", text: "x_y" },
    });
  });

  it("a template-literal message is dynamic, and a message-only call has no keys", () => {
    expect(one("log.error(`failed: ${x}`);")).toMatchObject({ receiver: "other", level: "error", keys: [], message: { kind: "dynamic" } });
    expect(one(`log.warn("plain_event");`)).toMatchObject({ keys: [], message: { kind: "literal", text: "plain_event" } });
    expect(one("log.warn(`no_substitution`);")).toMatchObject({ keys: [], message: { kind: "literal", text: "no_substitution" } });
    expect(one(`log.info({ a: 1 }, msg);`)).toMatchObject({ keys: ["a"], message: { kind: "dynamic" } });
  });

  it("a first argument that isn't an object literal, or spreads one, can't be read", () => {
    expect(one(`logger.warn(summary, "done");`)).toMatchObject({ keys: null, message: { kind: "literal", text: "done" } });
    expect(one(`logger.warn({ ...x, a: 1 }, "done");`)).toMatchObject({ keys: null });
    expect(one(`logger.warn({ [k]: 1 }, "done");`)).toMatchObject({ keys: null });
    expect(one(`logger.warn({ a, "b_c": 2 }, "done");`)).toMatchObject({ keys: ["a", "b_c"] });
    expect(one(`logger.info({ a: 1 });`)).toMatchObject({ keys: ["a"], message: null });
  });

  it("a choice between two object literals has both branches' keys; one unreadable branch makes it unreadable", () => {
    expect(one(`request.log.warn(c ? { layer, ip } : { layer, group }, "rate_limited");`)).toMatchObject({ keys: ["layer", "ip", "group"] });
    expect(one(`request.log.warn(c ? { layer } : other, "rate_limited");`)).toMatchObject({ keys: null });
  });

  it("an alias or child of request.log, and a FastifyBaseLogger parameter, are request loggers", () => {
    const aliased = logCallsIn("src/x.ts", `const l = request.log;\nl.info("m");`);
    expect(aliased).toEqual([expect.objectContaining({ receiver: "request", line: 2 })]);
    const child = logCallsIn("src/x.ts", `const c = req.log.child({ k: 1 });\nc.warn("m");`);
    expect(child).toEqual([expect.objectContaining({ receiver: "request" })]);
    const param = logCallsIn("src/x.ts", `function f(log: FastifyBaseLogger) { log.info("m"); }`);
    expect(param).toEqual([expect.objectContaining({ receiver: "request" })]);
    expect(one(`request.log.child({ a: 1 }).info("m");`)).toMatchObject({ receiver: "request" });
  });

  it("optional chaining is read, and all six levels; other methods and non-loggers are not", () => {
    expect(one(`deps.logger?.info({ signal }, "shutdown_started");`)).toMatchObject({ receiver: "other", keys: ["signal"] });
    const levels = logCallsIn("src/x.ts", ["trace", "debug", "info", "warn", "error", "fatal"].map((l) => `log.${l}("e");`).join("\n"));
    expect(levels.map((c) => c.level)).toEqual(["trace", "debug", "info", "warn", "error", "fatal"]);
    expect(logCallsIn("src/x.ts", `log.child({ a: 1 }); console.error("x"); catalog.info("x"); log.level;`)).toEqual([]);
    expect(one(`bootLogger.fatal({ err }, "startup_failed");`)).toMatchObject({ level: "fatal", receiver: "other" });
    expect(one(`this.#log.info({ a: 1 }, "e");`)).toMatchObject({ keys: ["a"] });
  });
});

/**
 * The rule (docs/DESIGN.md, apps/api/CLAUDE.md): a log line's fields are snake_case; a fixed message is a snake_case
 * event name; a request's line doesn't pass a field the request logger already binds; free text only in these files.
 */
const FREE_TEXT_FILES = new Set([
  "src/cli-support.ts",
  "src/records/cli.ts",
  "src/account/purge-cli.ts",
  "src/account/purge.ts",
  "src/seed/cli.ts",
  "src/seed/catalog.ts",
  "src/telemetry/diag.ts",
]);

/** Fields every request line already has (and their old spellings): `reqId`, `user_id`, `client_ip`, and the mixin's `trace_id` / `span_id`. */
const BOUND_FIELDS = new Set(["user_id", "client_ip", "reqId", "trace_id", "span_id", "request_id", "userId", "ip"]);

/** `path:key` — a request call that may pass a bound field, because the binding is absent there. */
const BOUND_FIELD_EXCEPTIONS = new Set<string>([]);

/** `path:level:message` (no line number, so an edit above it doesn't move it) — a call whose field object can't be read, each with its reason. */
const UNREADABLE_OK = new Set<string>([
  // db_login_checked: loginFactsLogFields (src/db/login-check.ts) builds the literal; login-check.test.ts pins its keys.
  "src/server.ts:info:db_login_checked",
  "src/server.ts:error:db_login_checked",
]);

const EVENT_NAME = /^[a-z][a-z0-9_]*$/;

const allCalls = (): LogCall[] => srcFiles().flatMap((f) => logCallsIn(rel(f), readFileSync(f, "utf8")));
const where = (c: LogCall) => `${c.path}:${c.line}`;
const messageKey = (c: LogCall) => `${c.path}:${c.level}:${c.message?.kind === "literal" ? c.message.text : "?"}`;

describe("refactor 2 PR 2 review — the reader misses no logger", () => {
  it("a logger named sink is read (db.ts's Prisma lines, telemetry/diag.ts)", () => {
    expect(one(`sink.warn({ prisma_target: t }, "prisma_warn");`)).toMatchObject({ receiver: "other", keys: ["prisma_target"] });
  });

  it("a level call on a receiver the reader doesn't know is reported, console excepted", () => {
    expect(missedLevelCalls("src/x.ts", `out.warn({ a: 1 }, "e");\nconsole.error("x");\nlog.info("e");`)).toEqual([{ path: "src/x.ts", line: 1, receiver: "out" }]);
  });

  it("reply.log, a destructured log, a FastifyRequest or FastifyReply parameter, and union or indexed logger types are request loggers", () => {
    expect(one(`reply.log.info({ a: 1 }, "e");`)).toMatchObject({ receiver: "request" });
    expect(logCallsIn("src/x.ts", `const { log } = request;\nlog.info("e");`)).toEqual([expect.objectContaining({ receiver: "request" })]);
    expect(logCallsIn("src/x.ts", `function h(r: FastifyRequest) { r.log.info("e"); }`)).toEqual([expect.objectContaining({ receiver: "request" })]);
    expect(logCallsIn("src/x.ts", `function h(rep: FastifyReply) { rep.log.info("e"); }`)).toEqual([expect.objectContaining({ receiver: "request" })]);
    expect(logCallsIn("src/x.ts", `function f(log: FastifyBaseLogger | undefined) { log?.info("e"); }`)).toEqual([expect.objectContaining({ receiver: "request" })]);
    expect(logCallsIn("src/x.ts", `function f(l: FastifyRequest["log"]) { l.info("e"); }`)).toEqual([expect.objectContaining({ receiver: "request" })]);
  });
});

describe("refactor 2 PR 2 — API log names", () => {
  const calls = allCalls();

  it("finds the log calls in src", () => {
    expect(calls.length).toBeGreaterThan(80);
  });

  it("every level call in src is on a logger the reader knows", () => {
    const missed = srcFiles().flatMap((f) => missedLevelCalls(rel(f), readFileSync(f, "utf8"))).map((m) => `${m.path}:${m.line} ${m.receiver}`);
    expect(missed).toEqual([]);
  });

  it("fields are snake_case", () => {
    const bad = calls.flatMap((c) => (c.keys ?? []).filter((k) => k !== "err" && !EVENT_NAME.test(k)).map((k) => `${where(c)} ${k}`));
    expect(bad).toEqual([]);
  });

  it("a fixed message is an event name", () => {
    const bad = calls
      .filter((c) => !FREE_TEXT_FILES.has(c.path) && c.message?.kind === "literal" && !EVENT_NAME.test(c.message.text))
      .map((c) => `${where(c)} ${c.message?.kind === "literal" ? c.message.text : ""}`);
    expect(bad).toEqual([]);
  });

  it("only the listed files write free text", () => {
    const bad = calls.filter((c) => !FREE_TEXT_FILES.has(c.path) && c.message?.kind === "dynamic").map(where);
    expect(bad).toEqual([]);
  });

  it("a request's line doesn't repeat a bound field", () => {
    const bad = calls
      .filter((c) => c.receiver === "request")
      .flatMap((c) => (c.keys ?? []).filter((k) => BOUND_FIELDS.has(k) && !BOUND_FIELD_EXCEPTIONS.has(`${c.path}:${k}`)).map((k) => `${where(c)} ${k}`));
    expect(bad).toEqual([]);
  });

  it("every field object can be read", () => {
    const bad = calls.filter((c) => c.keys === null && !FREE_TEXT_FILES.has(c.path) && !UNREADABLE_OK.has(messageKey(c))).map((c) => `${where(c)} ${c.level} ${c.message?.kind === "literal" ? c.message.text : "?"}`);
    expect(bad).toEqual([]);
  });
});
