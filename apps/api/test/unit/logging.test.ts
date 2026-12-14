import { describe, it, expect } from "vitest";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { ResponseSerializationError } from "fastify-type-provider-zod";
import { createLogger, loggerOptions } from "../../src/logging.js";
import { InternalError } from "../../src/errors/app-error.js";
import { BEARER_JSON, buildTestApp, testConfig } from "../helpers/build-test-app.js";
import { FakeUserRepository, authContext } from "../helpers/fakes.js";
import type { UserRecord } from "../../src/repositories/user.js";

/**
 * Issue #7 / Spec 01 §7: `email` / `display_name` must never reach a log line.
 * Every test here logs through the *real* logger config (`createLogger`) into
 * a capture stream and asserts the PII string is absent from the raw output —
 * not just from one field — so a leak via a message, a stack, or a nested key
 * all fail the same way.
 */

const EMAIL = "leak-probe@example.com";
const NAME = "Leak Probe";

function capture(): { lines: string[]; logger: ReturnType<typeof createLogger> } {
  const lines: string[] = [];
  const logger = createLogger(testConfig(), { write: (s: string) => lines.push(s) });
  return { lines, logger };
}

/** Mimics `@prisma/client`'s error classes without importing the generated client. */
class PrismaClientKnownRequestError extends Error {
  code: string;
  meta: Record<string, unknown>;
  clientVersion = "6.19.3";
  constructor(message: string, code: string, meta: Record<string, unknown>) {
    super(message);
    this.name = "PrismaClientKnownRequestError";
    this.code = code;
    this.meta = meta;
  }
}

class PrismaClientValidationError extends Error {
  clientVersion = "6.19.3";
  constructor(message: string) {
    super(message);
    this.name = "PrismaClientValidationError";
  }
}

describe("createLogger — PII redaction (#7)", () => {
  it("drops `meta` from a Prisma known-request error logged via { err }", () => {
    const { lines, logger } = capture();
    const err = new PrismaClientKnownRequestError("Unique constraint failed", "P2002", {
      target: ["email"],
      email: EMAIL,
    });
    logger.error({ err }, "request_error");
    const out = lines.join("");
    expect(out).not.toContain(EMAIL);
    // The parts that help debugging survive.
    expect(out).toContain("PrismaClientKnownRequestError");
    expect(out).toContain("P2002");
  });

  it("redacts a Prisma validation error whose message dumps query arguments", () => {
    const { lines, logger } = capture();
    const err = new PrismaClientValidationError(
      `Invalid \`prisma.user.update()\` invocation:\n{ data: { email: "${EMAIL}", displayName: "${NAME}" } }`,
    );
    logger.error({ err }, "request_error");
    const out = lines.join("");
    expect(out).not.toContain(EMAIL);
    expect(out).not.toContain(NAME);
    expect(out).toContain("PrismaClientValidationError");
  });

  it("redacts a Prisma error that is the `cause` of one of our own errors", () => {
    const { lines, logger } = capture();
    const inner = new PrismaClientValidationError(`Argument email: "${EMAIL}"`);
    const err = new Error("profile update failed", { cause: inner });
    logger.error({ err }, "request_error");
    const out = lines.join("");
    expect(out).not.toContain(EMAIL);
    expect(out).toContain("profile update failed");
  });

  it("redacts a Prisma error inside an AggregateError's `errors`", () => {
    const { lines, logger } = capture();
    const inner = new PrismaClientValidationError(`Argument email: "${EMAIL}"`);
    const err = new AggregateError([inner, new Error("other")], "all failed");
    logger.error({ err }, "request_error");
    const out = lines.join("");
    expect(out).not.toContain(EMAIL);
    expect(out).toContain("all failed");
    expect(out).toContain("other");
  });

  it("fails closed on an over-deep cause chain rather than logging it unscrubbed", () => {
    const { lines, logger } = capture();
    let err: Error = new PrismaClientValidationError(`Argument email: "${EMAIL}"`);
    for (let i = 0; i < 12; i++) err = new Error(`wrap ${i}`, { cause: err });
    logger.error({ err }, "request_error");
    expect(lines.join("")).not.toContain(EMAIL);
  });

  it("redacts top-level email / displayName / claims keys (e.g. `log.info(request.auth)`)", () => {
    const { lines, logger } = capture();
    const ns = testConfig().auth0.claimNamespace;
    logger.info(
      authContext({ email: EMAIL, claims: { sub: "auth0|1", [`${ns}email`]: EMAIL } }),
      "auth spread at top level",
    );
    logger.info({ displayName: NAME, display_name: NAME, id: "u1" }, "profile");
    const out = lines.join("");
    expect(out).not.toContain(EMAIL);
    expect(out).not.toContain(NAME);
    expect(out).toContain('"id":"u1"');
  });

  it("still logs message and stack for an ordinary error (control)", () => {
    const { lines, logger } = capture();
    logger.error({ err: new Error("connect ECONNREFUSED db:5432") }, "request_error");
    const out = lines.join("");
    expect(out).toContain("connect ECONNREFUSED db:5432");
    expect(out).toMatch(/"stack":"Error: connect ECONNREFUSED/);
  });

  it("redacts email / displayName keys three levels deep", () => {
    const { lines, logger } = capture();
    logger.info({ ctx: { user: { email: EMAIL, displayName: NAME, id: "u1" } } }, "x");
    const out = lines.join("");
    expect(out).not.toContain(EMAIL);
    expect(out).not.toContain(NAME);
    expect(out).toContain('"id":"u1"');
  });

  it("redacts a logged auth context's raw `claims` and the namespaced claim keys", () => {
    const { lines, logger } = capture();
    const ns = testConfig().auth0.claimNamespace;
    const auth = authContext({
      email: EMAIL,
      claims: { sub: "auth0|1", [`${ns}email`]: EMAIL },
    });
    logger.info({ auth }, "auth");
    logger.info({ [`${ns}email`]: EMAIL, sub: "auth0|1" }, "top-level claim key");
    logger.info({ token: { [`${ns}email`]: EMAIL } }, "nested claim key");
    const out = lines.join("");
    expect(out).not.toContain(EMAIL);
    expect(out).toContain("auth0|1");
  });

  it("redacts request headers if a request object is ever logged in full", () => {
    const { lines, logger } = capture();
    logger.info(
      { req: { method: "GET", headers: { authorization: "Bearer secret", "x-user-email": EMAIL } } },
      "req",
    );
    const out = lines.join("");
    expect(out).not.toContain("Bearer secret");
    expect(out).not.toContain(EMAIL);
  });
});

describe("createLogger — Zod issues in a logged error chain are scrubbed (#11)", () => {
  /** The chain `normalizeError` builds for a response-schema violation. */
  function responseViolation(zodError: z.ZodError): Error {
    return new InternalError("response schema violation", {
      cause: new ResponseSerializationError("GET", "/v1/me", { cause: zodError }),
    });
  }

  function logged(err: unknown): string {
    const { lines, logger } = capture();
    logger.error({ err }, "request_error");
    return lines.join("");
  }

  it("drops a custom issue message that interpolates the value", () => {
    const schema = z.object({
      email: z.string().refine(() => false, { error: (iss) => `not allowed: ${String(iss.input)}` }),
    });
    const out = logged(responseViolation(schema.safeParse({ email: EMAIL }).error!));
    expect(out).not.toContain(EMAIL);
    expect(out).toContain('"code":"custom"');
    expect(out).toContain('"path":["email"]');
  });

  it("drops `input` when the parse reported it (`reportInput: true`)", () => {
    const schema = z.object({ displayName: z.string().max(3) });
    const out = logged(
      responseViolation(schema.safeParse({ displayName: NAME }, { reportInput: true }).error!),
    );
    expect(out).not.toContain(NAME);
    expect(out).toContain('"code":"too_big"');
  });

  it("drops values a superRefine puts in `params`", () => {
    const schema = z.string().superRefine((v, ctx) => {
      ctx.addIssue({ code: "custom", message: "rejected", params: { seen: v } });
    });
    const out = logged(responseViolation(schema.safeParse(EMAIL).error!));
    expect(out).not.toContain(EMAIL);
  });

  it("scrubs the issues nested in a union's branches", () => {
    // Both branches accept the type and then fail, so Zod reports `invalid_union`
    // with each branch's issues nested in `errors`.
    const branch = (label: string) =>
      z.string().refine(() => false, { error: (iss) => `${label} saw ${String(iss.input)}` });
    const schema = z.union([branch("first"), branch("second")]);
    const out = logged(responseViolation(schema.safeParse(EMAIL).error!));
    expect(out).not.toContain(EMAIL);
    expect(out).toContain('"code":"invalid_union"');
    // Each branch's issues survive, scrubbed — not dropped wholesale.
    expect(out).toContain('"errors":[[{"code":"custom","path":[]}],[{"code":"custom","path":[]}]]');
  });

  it("drops a custom message attached to a built-in check (the issue keeps its built-in code)", () => {
    const schema = z.object({
      displayName: z.string().max(3, { error: (iss) => `${String(iss.input)} is too long` }),
    });
    const out = logged(responseViolation(schema.safeParse({ displayName: NAME }).error!));
    expect(out).not.toContain(NAME);
    expect(out).toContain('"code":"too_big"');
  });

  it("keeps what debugging needs: name, path, code, format, bounds, unrecognized key names — and no regex `pattern`", () => {
    const schema = z.strictObject({ email: z.email(), displayName: z.string().max(3) });
    const out = logged(
      responseViolation(
        schema.safeParse({ email: "not-an-email", displayName: NAME, auth_sub: "auth0|x" }).error!,
      ),
    );
    expect(out).toContain('"name":"ZodError"');
    expect(out).toContain('"code":"invalid_format"');
    expect(out).toContain('"format":"email"');
    expect(out).toContain('"path":["displayName"]');
    expect(out).toContain('"maximum":3');
    expect(out).toContain('"keys":["auth_sub"]');
    expect(out).not.toContain("auth0|x");
    expect(out).not.toContain("not-an-email");
    expect(out).not.toContain('"pattern"');
    // The outer errors are untouched.
    expect(out).toContain("response schema violation");
    expect(out).toContain("FST_ERR_RESPONSE_SERIALIZATION");
  });

  it("masks a path segment that is not an identifier or index (a record keyed by user data)", () => {
    const schema = z.record(z.string(), z.number());
    const out = logged(responseViolation(schema.safeParse({ [EMAIL]: "not a number" }).error!));
    expect(out).toContain('"path":["*"]');
    expect(out).not.toContain(EMAIL);
  });

  it("caps the number of issues logged", () => {
    const schema = z.array(z.string().max(1));
    const out = logged(responseViolation(schema.safeParse(Array.from({ length: 25 }, () => "xx")).error!));
    expect(out.match(/"code":"too_big"/g)).toHaveLength(20);
    expect(out).toContain('"issuesTruncated":5');
  });

  it("scrubs a hand-built ZodError, which in Zod v4 is not an `instanceof Error`", () => {
    const handBuilt = new z.ZodError([
      { code: "custom", path: ["email"], message: `saw ${EMAIL}`, input: EMAIL },
    ]);
    expect(handBuilt instanceof Error).toBe(false);
    const asCause = logged(new Error("outer", { cause: handBuilt }));
    expect(asCause).not.toContain(EMAIL);
    expect(asCause).toContain('"path":["email"]');
    expect(logged(handBuilt)).not.toContain(EMAIL);
  });

  it("leaves a non-Zod chain as it was (control)", () => {
    const err = new Error("outer", { cause: new Error("connect ECONNREFUSED db:5432") });
    expect(logged(err)).toContain("connect ECONNREFUSED db:5432");
  });
});

describe("createLogger — a request-validation error's `validation[]` and message are scrubbed (#57)", () => {
  function logged(err: unknown): string {
    const { lines, logger } = capture();
    logger.error({ err }, "request_error");
    return lines.join("");
  }

  /** The shape Fastify's `wrapValidationError` builds from `fastify-type-provider-zod`'s entries. */
  function fastifyValidationError(validation: unknown[]): Error {
    const err = Object.assign(new Error(`body/displayName ${NAME} is too long`), {
      statusCode: 400,
      code: "FST_ERR_VALIDATION",
      validation,
      validationContext: "body",
    });
    return err;
  }

  it("keeps instancePath + keyword (+ schema bounds) per entry and drops message, input and the joined message", () => {
    const out = logged(
      fastifyValidationError([
        { keyword: "too_big", instancePath: "/displayName", schemaPath: "#/displayName/too_big", message: `${NAME} is too long`, params: { input: NAME, maximum: 3 } },
      ]),
    );
    expect(out).not.toContain(NAME);
    expect(out).toContain('"validation":[{"instancePath":"/displayName","keyword":"too_big","params":{"maximum":3}}]');
    expect(out).toContain('"code":"FST_ERR_VALIDATION"');
    expect(out).toContain('"statusCode":400');
    expect(out).toContain('"validationContext":"body"');
    expect(out).toContain("[scrubbed validation error: 1 issue(s)]");
  });

  it("keeps the schema's own bounds from `params`, but not request-supplied key names", () => {
    const out = logged(
      fastifyValidationError([
        { keyword: "too_big", instancePath: "/displayName", message: NAME, params: { origin: "string", maximum: 3, inclusive: true, input: NAME } },
        { keyword: "unrecognized_keys", instancePath: "", message: NAME, params: { keys: [EMAIL] } },
      ]),
    );
    expect(out).toContain('{"instancePath":"/displayName","keyword":"too_big","params":{"origin":"string","maximum":3,"inclusive":true}}');
    expect(out).toContain('{"instancePath":"","keyword":"unrecognized_keys"}');
    expect(out).not.toContain(NAME);
    expect(out).not.toContain(EMAIL);
  });

  // Code review: `instancePath` is the issue path joined with `/`, so a key a client chose (a record keyed
  // by email) would reach the log through it. Only identifier-shaped segments and indexes are kept.
  it("masks path segments that are not identifiers or indexes (a request-chosen record key)", () => {
    const out = logged(fastifyValidationError([{ keyword: "too_big", instancePath: `/byEmail/${EMAIL}/sets/0`, message: "x" }]));
    expect(out).toContain('"instancePath":"/byEmail/*/sets/0"');
    expect(out).not.toContain(EMAIL);
  });

  it("drops non-string instancePath / keyword rather than logging them", () => {
    const out = logged(fastifyValidationError([{ keyword: { seen: NAME }, instancePath: NAME.length, message: NAME }]));
    expect(out).not.toContain(NAME);
    expect(out).toContain('"validation":[{}]');
  });

  it("caps the number of entries logged", () => {
    const entries = Array.from({ length: 25 }, (_, i) => ({ keyword: "custom", instancePath: `/items/${i}`, message: NAME }));
    const out = logged(fastifyValidationError(entries));
    expect(out.match(/"keyword":"custom"/g)).toHaveLength(20);
    expect(out).toContain('"issuesTruncated":5');
  });

  it("scrubs a validation error that sits in a cause chain", () => {
    const out = logged(new Error("outer", { cause: fastifyValidationError([{ keyword: "custom", instancePath: "/email", message: `saw ${EMAIL}` }]) }));
    expect(out).not.toContain(EMAIL);
    expect(out).toContain('"instancePath":"/email"');
    expect(out).toContain("outer");
  });

  it("end to end: a body schema whose custom message echoes the value is logged without it", async () => {
    const { lines, logger } = capture();
    const { app } = await buildTestApp({ logger });
    // Test-only root route: the request schema echoes the value (the regression #57 guards against).
    app.withTypeProvider<ZodTypeProvider>().post(
      "/__probe/pii-request",
      {
        schema: {
          body: z.object({
            displayName: z.string().max(3, { error: (iss) => `${String(iss.input)} is too long` }),
            email: z.string().refine(() => false, { error: (iss) => `rejected ${String(iss.input)}`, params: { seen: EMAIL } }),
          }),
          response: { 200: z.object({ ok: z.boolean() }) },
        },
      },
      async () => ({ ok: true }),
    );
    const res = await app.inject({
      method: "POST",
      url: "/__probe/pii-request",
      headers: { "content-type": "application/json" },
      payload: { displayName: NAME, email: EMAIL },
    });
    expect(res.statusCode).toBe(422);
    const out = lines.join("");
    // A 422 is a client error, logged at info since #27 / BL-5; the scrub applies to it all the same.
    expect(out).toContain("request_rejected");
    expect(out).toContain('"instancePath":"/displayName","keyword":"too_big"');
    expect(out).toContain('"instancePath":"/email","keyword":"custom"');
    expect(out).not.toContain(NAME);
    expect(out).not.toContain(EMAIL);
    await app.close();
  });
});

describe("error handler + real logger — end to end (#7)", () => {
  class ThrowingUserRepository extends FakeUserRepository {
    override async updateProfile(): Promise<UserRecord> {
      throw new PrismaClientValidationError(
        `Invalid \`prisma.user.update()\` invocation:\n{ data: { displayName: "${NAME}", email: "${EMAIL}" } }`,
      );
    }
  }

  it("a Prisma error thrown by a route is logged without the PII in its message", async () => {
    const { lines, logger } = capture();
    const { app } = await buildTestApp({
      logger,
      userRepository: new ThrowingUserRepository(),
    });
    const res = await app.inject({
      method: "PATCH",
      url: "/v1/me",
      headers: BEARER_JSON,
      payload: { displayName: NAME },
    });
    expect(res.statusCode).toBe(500);
    const out = lines.join("");
    expect(out).toContain("request_error");
    expect(out).not.toContain(EMAIL);
    expect(out).not.toContain(NAME);
  });

  it("#11 — a response-schema violation carrying an email is logged without it", async () => {
    const { lines, logger } = capture();
    const { app } = await buildTestApp({ logger });
    // Test-only root route: its handler returns a value its own response schema
    // rejects, through a custom message that echoes the value.
    app.withTypeProvider<ZodTypeProvider>().get(
      "/__probe/pii-response",
      {
        schema: {
          response: {
            200: z.object({
              email: z.string().refine(() => false, { error: (iss) => `rejected ${String(iss.input)}` }),
            }),
          },
        },
      },
      async () => ({ email: EMAIL }),
    );
    const res = await app.inject({ method: "GET", url: "/__probe/pii-response" });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain(EMAIL);
    const out = lines.join("");
    expect(out).toContain("request_error");
    // Real requests carry `zod/v4/core`'s `$ZodError` (the provider parses with core).
    expect(out).toContain('"name":"$ZodError"');
    expect(out).toContain('"path":["email"]');
    expect(out).not.toContain(EMAIL);
  });
});

describe("AC9 — log ↔ trace correlation mixin", () => {
  it("adds nothing when there is no active sampled span", () => {
    const opts = loggerOptions(testConfig());
    expect(opts.mixin!({}, 30, undefined as never)).toEqual({});
  });
});

describe("refactor 2 PR 1 §3.2 — a Prisma error logs its SQLSTATE and call frames", () => {
  const ROW = "row text leak-probe@example.com";

  function logged(err: Error): Record<string, unknown> {
    const { lines, logger } = capture();
    logger.error({ err }, "request_error");
    return JSON.parse(lines.join("")).err as Record<string, unknown>;
  }

  it("a P2010 keeps its SQLSTATE and only real frames, never the row text or a forged frame", () => {
    const err = new PrismaClientKnownRequestError(
      `Raw query failed. Code: \`23514\`. Message: \`${ROW}\n    at evil (/x:1:1)\``,
      "P2010",
      { code: "23514", message: ROW },
    );
    const out = logged(err);
    expect(out.sqlstate).toBe("23514");
    expect(out.code).toBe("P2010");
    const stack = String(out.stack).split("\n");
    expect(stack[0]).toBe("PrismaClientKnownRequestError: [redacted]");
    expect(stack.length).toBeGreaterThan(1);
    for (const line of stack.slice(1)) expect(line).toMatch(/^at /);
    const text = JSON.stringify(out);
    expect(text).not.toContain("leak-probe@example.com");
    expect(text).not.toContain("evil");
  });

  it("a Prisma error with no meta.code has no sqlstate key", () => {
    const out = logged(new PrismaClientKnownRequestError("Unique constraint failed", "P2002", { target: ["email"] }));
    expect(out).not.toHaveProperty("sqlstate");
  });

  it("a SQLSTATE that isn't a five-character code is left out", () => {
    const out = logged(new PrismaClientKnownRequestError("x", "P2010", { code: "not a code!" }));
    expect(out).not.toHaveProperty("sqlstate");
  });
});
