import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import {
  AccountDeletedError,
  BadRequestError,
  ExerciseImmutableUseForkError,
  ExerciseRetiredError,
  InternalError,
  InvalidTokenError,
  NotFoundError,
  UnauthenticatedError,
  ValidationError,
} from "../../src/errors/app-error.js";
import { registerErrorContract } from "../../src/errors/contract.js";
import { capturingLogger } from "../helpers/capturing-logger.js";
import { BEARER, buildTestApp } from "../helpers/build-test-app.js";
import { fakeVerifier } from "../helpers/fakes.js";

function appThrowing(err: Error) {
  const { logger, lines } = capturingLogger();
  const app = Fastify({ loggerInstance: logger });
  registerErrorContract(app);
  app.get("/x", { schema: { hide: true } }, async () => {
    throw err;
  });
  return { app, lines };
}

const PINO_INFO = 30;
const PINO_WARN = 40;
const PINO_ERROR = 50;

describe("#27 / BL-5 — a client error logs at info (a failed token check at warn); error is for server faults", () => {
  it.each([
    ["404 not-found", new NotFoundError(), 404, "not-found"],
    ["409 exercise-retired", new ExerciseRetiredError(), 409, "exercise-retired"],
    ["409 exercise-immutable-use-fork", new ExerciseImmutableUseForkError(), 409, "exercise-immutable-use-fork"],
    ["422 validation-error", new ValidationError([{ path: "name", message: "required" }]), 422, "validation-error"],
    ["401 unauthenticated (no token)", new UnauthenticatedError(), 401, "unauthenticated"],
    ["403 account-deleted", new AccountDeletedError(), 403, "account-deleted"],
    ["400 bad-request", new BadRequestError(), 400, "bad-request"],
  ])("%s → one info 'request_rejected' line with slug and status, no error line", async (_label, err, status, slug) => {
    const { app, lines } = appThrowing(err);
    const res = await app.inject({ method: "GET", url: "/x" });
    expect(res.statusCode).toBe(status);
    const rejected = lines.filter((l) => l.msg === "request_rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ level: PINO_INFO, slug, status });
    expect(lines.some((l) => l.level === PINO_ERROR)).toBe(false);
  });

  it("401 invalid-token (a token that fails verification) is a warn, so a broken auth setup stands out", async () => {
    const { app, lines } = appThrowing(new InvalidTokenError("signature check failed"));
    const res = await app.inject({ method: "GET", url: "/x" });
    expect(res.statusCode).toBe(401);
    const rejected = lines.filter((l) => l.msg === "request_rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ level: PINO_WARN, slug: "invalid-token", status: 401 });
    expect(lines.some((l) => l.level === PINO_ERROR)).toBe(false);
  });

  it("the problem sent is the one the level was picked from (a plain Error → one 500 body)", async () => {
    const { app } = appThrowing(new Error("boom"));
    const res = await app.inject({ method: "GET", url: "/x" });
    expect(res.json()).toMatchObject({ status: 500, type: expect.stringContaining("internal"), detail: "An unexpected error occurred." });
    expect(res.body).not.toContain("boom");
  });

  it.each([
    ["an InternalError", new InternalError()],
    ["a plain Error", new Error("boom")],
  ])("%s (500) still logs at error as 'request_error'", async (_label, err) => {
    const { app, lines } = appThrowing(err);
    const res = await app.inject({ method: "GET", url: "/x" });
    expect(res.statusCode).toBe(500);
    const logged = lines.filter((l) => l.msg === "request_error");
    expect(logged).toHaveLength(1);
    expect(logged[0]!.level).toBe(PINO_ERROR);
    expect(lines.some((l) => l.msg === "request_rejected")).toBe(false);
  });
});

describe("refactor 2 PR 1 §3.1 — the invalid-token warn is reached through the real auth hook", () => {
  it("a token the verifier refuses logs one warn 'request_rejected' with slug invalid-token", async () => {
    const { logger, lines } = capturingLogger();
    const { app } = await buildTestApp({
      logger,
      tokenVerifier: fakeVerifier(() => {
        throw new InvalidTokenError("ERR_JWS_SIGNATURE_VERIFICATION_FAILED: signature verification failed");
      }),
    });
    const res = await app.inject({ method: "GET", url: "/v1/me", headers: BEARER });
    expect(res.statusCode).toBe(401);
    const rejected = lines.filter((l) => l.msg === "request_rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ level: PINO_WARN, slug: "invalid-token", status: 401 });
    expect(lines.some((l) => l.level === PINO_ERROR)).toBe(false);
  });
});

describe("refactor 2 PR 2 §4.1 — a 5xx line stands alone", () => {
  it("a plain Error logs one error line with the route template and the problem's slug, never the concrete URL", async () => {
    const { logger, lines, raw } = capturingLogger();
    const app = Fastify({ loggerInstance: logger });
    registerErrorContract(app);
    app.get("/things/:id", { schema: { hide: true } }, async () => {
      throw new Error("boom");
    });
    const id = "0192a1b2-0000-7000-8000-00000000c0de";
    const res = await app.inject({ method: "GET", url: `/things/${id}` });
    expect(res.statusCode).toBe(500);
    const errors = lines.filter((l) => l.level === PINO_ERROR);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ route: "/things/:id", slug: "internal" });
    const errorRaw = raw.filter((r) => JSON.parse(r).level === PINO_ERROR);
    expect(errorRaw).toHaveLength(1);
    expect(errorRaw[0]).not.toContain(id);
  });
});
