import { describe, expect, it, vi } from "vitest";

const constructed = vi.hoisted(() => [] as unknown[]);
const handlers = vi.hoisted(() => [] as [string, (e: unknown) => void][]);
vi.mock("@prisma/client", () => ({
  PrismaClient: class {
    constructor(options: unknown) {
      constructed.push(options);
    }
    $on(event: string, cb: (e: unknown) => void) {
      handlers.push([event, cb]);
    }
  },
}));

const { prismaFor, resolveDatabaseUrl, withoutRowValues } = await import("../../src/db.js");

describe("#21 — one Prisma client factory for the server and the operator CLIs", () => {
  it("prismaFor always resolves the raw URL (TLS + pool backfill), and with no sink Prisma logs nothing of its own", () => {
    constructed.length = 0;
    handlers.length = 0;
    const raw = "postgresql://u:p@host:5432/sin";
    prismaFor(raw);
    // minor 415: no `log` option, so Prisma prints no line of its own; minor 1322: no code frame in its messages
    expect(constructed).toEqual([{ datasourceUrl: resolveDatabaseUrl(raw), errorFormat: "minimal" }]);
    expect(handlers).toEqual([]);
    expect(new URL((constructed[0] as { datasourceUrl: string }).datasourceUrl).searchParams.get("sslaccept")).toBe("strict");
  });

  it("the seed and records CLIs build their client through prismaFor, not new PrismaClient", async () => {
    const { readFileSync } = await import("node:fs");
    for (const path of ["../../src/seed/cli.ts", "../../src/records/cli.ts"]) {
      const source = readFileSync(new URL(path, import.meta.url), "utf8");
      expect(source, path).toContain("prismaFor(databaseUrl)");
      expect(source, path).not.toContain("new PrismaClient");
    }
  });
});

const sinkOf = () => ({ warn: vi.fn(), error: vi.fn() });
const fire = (event: string, message: string, target = "quaint") => {
  for (const [e, cb] of handlers) if (e === event) cb({ timestamp: new Date(0), target, message });
};

describe("minor 415 — the API's Prisma lines go through pino, masked", () => {
  it("minor 415: with a sink, warn and error are events", () => {
    constructed.length = 0;
    handlers.length = 0;
    prismaFor("postgresql://u:p@host:5432/sin", sinkOf());
    expect((constructed[0] as { log?: unknown }).log).toEqual([
      { emit: "event", level: "warn" },
      { emit: "event", level: "error" },
    ]);
    expect(handlers.map(([e]) => e)).toEqual(["warn", "error"]);
    // minor 1322: Prisma's default format quotes the calling source lines, arguments included
    expect((constructed[0] as { errorFormat?: unknown }).errorFormat).toBe("minimal");
  });

  it("minor 415: an error event reaches the sink with the host and password masked", () => {
    handlers.length = 0;
    const sink = sinkOf();
    prismaFor("postgresql://sin:s3cret@db.example.test:5432/sin", sink);
    fire("error", "Can't reach database server at `db.example.test:5432` (s3cret)");
    expect(sink.error).toHaveBeenCalledTimes(1);
    expect(sink.error).toHaveBeenCalledWith({ prisma_target: "quaint", message: "Can't reach database server at `***` (***)" }, "prisma_error");
    fire("warn", "slow at db.example.test");
    expect(sink.warn).toHaveBeenCalledWith({ prisma_target: "quaint", message: "slow at ***" }, "prisma_warn");
  });

  it("minor 1319: on a local host (compose's `db`) the password is masked and words that contain the host stay whole", () => {
    handlers.length = 0;
    const sink = sinkOf();
    prismaFor("postgresql://sin_app:local-pw-1@db:5432/sin?sslmode=disable", sink);
    fire("error", "column dbname failed for local-pw-1");
    expect(sink.error).toHaveBeenCalledWith({ prisma_target: "quaint", message: "column dbname failed for ***" }, "prisma_error");
  });

  it("Review Focus 1: a percent-encoded password is masked in both forms", () => {
    handlers.length = 0;
    const sink = sinkOf();
    prismaFor("postgresql://sin:p%40ss@db.example.test:5432/sin", sink);
    fire("error", "auth failed for p@ss");
    fire("error", "auth failed for p%40ss");
    expect(sink.error.mock.calls.map(([fields]) => (fields as { message: string }).message)).toEqual(["auth failed for ***", "auth failed for ***"]);
  });
});

describe("minor 1322 — a prisma_error line keeps the error and drops the row's values", () => {
  // Real Prisma 6.19.3 / Postgres 16 messages (owner login, 2026-12-10), with the values swapped for markers.
  const RAW_UNIQUE = "\nInvalid `prisma.$executeRaw()` invocation:\n\n\nRaw query failed. Code: `23505`. Message: `Key (user_id, lower(name))=(7, VAL-A) already exists.`";
  const RAW_CHECK =
    '\nInvalid `prisma.$executeRaw()` invocation:\n\n\nRaw query failed. Code: `23514`. Message: `ERROR: new row for relation "muscle_group" violates check constraint "muscle_group_name_check"\nDETAIL: Failing row contains (VAL-B, VAL-C (x)., 0, 2026-12-10 19:10:11.496791+00).`';
  const MODEL_CHECK =
    '\nInvalid `prisma.muscleGroup.create()` invocation:\n\n\nError occurred during query execution:\nConnectorError(ConnectorError { user_facing_error: None, kind: QueryError(PostgresError { code: "23514", message: "new row for relation \\"muscle_group\\" violates check constraint \\"muscle_group_name_check\\"", severity: "ERROR", detail: Some("Failing row contains (VAL-D, VAL-E)."), column: None, hint: None }), transient: false })';
  const VALIDATION =
    '\nInvalid `prisma.muscleGroup.create()` invocation:\n\n{\n  data: {\n    id: "VAL-F",\n    name: 42\n          ~~\n  }\n}\n\nArgument `name`: Invalid value provided. Expected String, provided Int.';
  const FOREIGN = "Raw query failed. Code: `23503`. Message: `Key (exercise_id)=(VAL-G) is not present in table \"exercise\".`";
  const EXCLUSION = "Message: `Key (during)=(VAL-H) conflicts with existing key (during)=(VAL-I).`";

  it.each([
    ["a raw unique violation", RAW_UNIQUE, ["Code: `23505`", "Key (user_id, lower(name))=(***) already exists."]],
    ["a raw check violation", RAW_CHECK, ['violates check constraint "muscle_group_name_check"', "Failing row contains (***)."]],
    ["a model call's check violation", MODEL_CHECK, ["muscle_group_name_check", "Failing row contains (***)."]],
    ["a validation error's argument block", VALIDATION, ["Invalid `prisma.muscleGroup.create()` invocation:", "{ arguments not logged }", "Argument `name`: Invalid value provided."]],
    ["a foreign-key violation", FOREIGN, ["Key (exercise_id)=(***) is not present"]],
    ["an exclusion conflict", EXCLUSION, ["Key (during)=(***) conflicts with existing key (during)=(***)."]],
  ])("minor 1322: %s keeps what failed and drops the values", (_name, message, kept) => {
    const out = withoutRowValues(message);
    expect(out).not.toMatch(/VAL-/);
    for (const k of kept) expect(out).toContain(k);
  });

  it("minor 1322: a message with no row values is unchanged (the boot case, minor 415)", () => {
    const m = "Can't reach database server at `***`\n\nPlease make sure your database server is running at `***`.";
    expect(withoutRowValues(m)).toBe(m);
  });

  it("minor 1322: the sink gets the line with the values dropped and the secrets masked", () => {
    handlers.length = 0;
    const sink = sinkOf();
    prismaFor("postgresql://sin:s3cret@db.example.test:5432/sin", sink);
    fire("error", RAW_UNIQUE + " via db.example.test");
    expect(sink.error).toHaveBeenCalledWith(
      { prisma_target: "quaint", message: withoutRowValues(RAW_UNIQUE) + " via ***" },
      "prisma_error",
    );
  });
});

describe("minor 1123 — the owner commands print no Prisma line and redact their failure", () => {
  it("minor 1123: each command builds its client with no sink and logs its failure redacted, never `{ err }`", async () => {
    const { readFileSync } = await import("node:fs");
    for (const path of ["../../src/seed/cli.ts", "../../src/records/cli.ts"]) {
      const source = readFileSync(new URL(path, import.meta.url), "utf8");
      expect(source, path).toMatch(/prismaFor\(databaseUrl\)/);
      expect(source, path).not.toMatch(/prismaFor\(databaseUrl,/);
      expect(source, path).not.toContain("{ err }");
      expect(source, path).toContain("redacted(err, owner.secrets)");
    }
  });
});
