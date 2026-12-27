import { describe, expect, it } from "vitest";
import type { FastifyBaseLogger } from "fastify";
import { buildTestApp, BEARER, testConfig, type TestAppOptions } from "../helpers/build-test-app.js";
import { capturingLogger } from "../helpers/capturing-logger.js";
import { FakeUserRepository, authContext, fakeVerifier, makeUser } from "../helpers/fakes.js";
import { AuthUnavailableError, InvalidTokenError } from "../../src/errors/app-error.js";
import { createLogger } from "../../src/logging.js";
import Fastify from "fastify";
import { authPlugin } from "../../src/plugins/auth.js";

/**
 * Refactor 2 PR 1 §3.1: the auth hook throws to the `/v1` scope's error handler instead of answering by itself, so
 * every auth failure leaves a line. The responses are pinned literally first: moving the answer to the handler must not
 * change a byte of them.
 */

const PINO_INFO = 30;
const PINO_WARN = 40;
const PINO_ERROR = 50;

interface Case {
  label: string;
  opts: () => TestAppOptions;
  headers: Record<string, string>;
  status: number;
  body: Record<string, unknown>;
}

function problem(slug: string, title: string, status: number, detail: string): Record<string, unknown> {
  return { type: `https://strengthinnumbers.app/problems/${slug}`, title, status, detail, instance: "<request id>" };
}

const CASES: Case[] = [
  {
    label: "(a) no Authorization header",
    opts: () => ({}),
    headers: {},
    status: 401,
    body: problem("unauthenticated", "Unauthenticated", 401, "Authentication is required to access this resource."),
  },
  {
    label: "(b) a token that fails verification",
    opts: () => ({ tokenVerifier: fakeVerifier(() => { throw new InvalidTokenError("signature check failed"); }) }),
    headers: BEARER,
    status: 401,
    body: problem("invalid-token", "Invalid token", 401, "The access token failed validation or is missing required claims."),
  },
  {
    label: "(c) the sign-in provider is unreachable",
    opts: () => ({ tokenVerifier: fakeVerifier(() => { throw new AuthUnavailableError("JWKS unavailable"); }) }),
    headers: BEARER,
    status: 503,
    body: problem("auth-unavailable", "Authentication temporarily unavailable", 503, "Unable to validate credentials right now. Please retry shortly."),
  },
  {
    label: "(d) the user lookup fails",
    opts: () => ({
      userRepository: Object.assign(new FakeUserRepository(), {
        findByAuthSub: async () => {
          throw new Error("database is down");
        },
      }),
    }),
    headers: BEARER,
    status: 500,
    body: problem("internal", "Internal server error", 500, "An unexpected error occurred."),
  },
  {
    label: "(e) a deleted account",
    opts: () => ({ userRepository: new FakeUserRepository([makeUser({ authSub: "auth0|user-123", deletedAt: new Date() })]) }),
    headers: BEARER,
    status: 403,
    body: problem("account-deleted", "Account deleted", 403, "This account has been deleted."),
  },
];

async function run(c: Case, logger: FastifyBaseLogger = capturingLogger().logger) {
  const { app } = await buildTestApp({ ...c.opts(), logger });
  const res = await app.inject({ method: "GET", url: "/v1/me", headers: c.headers });
  return res;
}

describe("refactor 2 PR 1 §3.1 — an auth failure answers exactly as before", () => {
  it.each(CASES)("$label", async (c) => {
    const res = await run(c);
    expect(res.statusCode).toBe(c.status);
    expect(res.headers["content-type"]).toBe("application/problem+json; charset=utf-8");
    expect(res.headers["cache-control"]).toBe("no-store");
    const body = res.json() as Record<string, unknown>;
    expect(typeof body.instance).toBe("string");
    expect({ ...body, instance: "<request id>" }).toEqual(c.body);
  });
});

describe("refactor 2 PR 1 §3.1 — an auth failure is logged", () => {
  const EXPECTED: Record<string, { msg: string; level: number; slug?: string }> = {
    "(a) no Authorization header": { msg: "request_rejected", level: PINO_INFO, slug: "unauthenticated" },
    "(b) a token that fails verification": { msg: "request_rejected", level: PINO_WARN, slug: "invalid-token" },
    "(c) the sign-in provider is unreachable": { msg: "request_error", level: PINO_ERROR },
    "(d) the user lookup fails": { msg: "request_error", level: PINO_ERROR },
    "(e) a deleted account": { msg: "request_rejected", level: PINO_INFO, slug: "account-deleted" },
  };

  it.each(CASES)("$label", async (c) => {
    const { logger, lines } = capturingLogger();
    await run(c, logger);
    const want = EXPECTED[c.label]!;
    const matching = lines.filter((l) => l.msg === "request_rejected" || l.msg === "request_error");
    expect(matching).toHaveLength(1);
    expect(matching[0]).toMatchObject({ msg: want.msg, level: want.level, ...(want.slug === undefined ? {} : { slug: want.slug }) });
  });

  it("a verification error's cause never reaches the log line (no token, no claim)", async () => {
    const raw: string[] = [];
    const logger = createLogger(testConfig(), { write: (s: string) => raw.push(s) });
    const err = new InvalidTokenError("JWSSignatureVerificationFailed: signature verification failed");
    err.cause = new Error("jwt eyJhbGciOi.SECRET.sig for someone@example.com");
    const res = await run(
      { ...CASES[1]!, opts: () => ({ tokenVerifier: fakeVerifier(() => { throw err; }) }) },
      logger,
    );
    expect(res.statusCode).toBe(401);
    const text = raw.join("");
    expect(text).toContain("request_rejected");
    expect(text).not.toContain("SECRET");
    expect(text).not.toContain("someone@example.com");
  });
});

describe("refactor 2 PR 1 §3.6 — user_provisioned is logged once, for a new user", () => {
  it("the first request for a new subject logs user_provisioned with user_id and no email; the second logs none", async () => {
    const { logger, lines } = capturingLogger();
    const repo = new FakeUserRepository();
    const { app } = await buildTestApp({
      logger,
      userRepository: repo,
      tokenVerifier: fakeVerifier(() => authContext({ authSub: "auth0|new", email: "new-person@example.com" })),
    });

    await app.inject({ method: "GET", url: "/v1/me", headers: BEARER });
    const first = lines.filter((l) => l.msg === "user_provisioned");
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ level: PINO_INFO, user_id: expect.any(String) });
    expect(first[0]).not.toHaveProperty("email");
    expect(JSON.stringify(first[0])).not.toContain("new-person@example.com");

    await app.inject({ method: "GET", url: "/v1/me", headers: BEARER });
    expect(lines.filter((l) => l.msg === "user_provisioned")).toHaveLength(1);
  });
});

describe("user_provisioned follows the app's log level, not the route's (Spec 13.2 code review)", () => {
  async function appWithWarnRoute(level: "info" | "warn") {
    const capture = capturingLogger({ level });
    const app = Fastify({ loggerInstance: capture.logger });
    await app.register(authPlugin, {
      tokenVerifier: fakeVerifier(() => authContext({ authSub: "auth0|quiet-route" })),
      userRepository: new FakeUserRepository(),
    });
    app.get("/quiet", { logLevel: "warn" }, async () => ({}));
    await app.ready();
    return { app, lines: capture.lines };
  }

  it("a new user's first request on a route at warn still logs user_provisioned at info, with user_id", async () => {
    const { app, lines } = await appWithWarnRoute("info");
    expect((await app.inject({ method: "GET", url: "/quiet", headers: BEARER })).statusCode).toBe(200);
    const provisioned = lines.filter((l) => l.msg === "user_provisioned");
    expect(provisioned).toHaveLength(1);
    expect(provisioned[0]).toMatchObject({ level: PINO_INFO, user_id: expect.any(String), reqId: expect.any(String) });
    expect(lines.filter((l) => l.msg === "request completed")).toEqual([]);
    await app.close();
  });

  it("an app logger at warn still keeps it out", async () => {
    const { app, lines } = await appWithWarnRoute("warn");
    expect((await app.inject({ method: "GET", url: "/quiet", headers: BEARER })).statusCode).toBe(200);
    expect(lines.filter((l) => l.msg === "user_provisioned")).toEqual([]);
    await app.close();
  });
});
