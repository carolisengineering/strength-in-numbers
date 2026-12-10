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

const { prismaFor, resolveDatabaseUrl } = await import("../../src/db.js");

describe("#21 — one Prisma client factory for the server and the operator CLIs", () => {
  it("prismaFor always resolves the raw URL (TLS + pool backfill), and with no sink Prisma logs nothing of its own", () => {
    constructed.length = 0;
    handlers.length = 0;
    const raw = "postgresql://u:p@host:5432/sin";
    prismaFor(raw);
    // minor 415: no `log` option, so Prisma prints no line of its own
    expect(constructed).toEqual([{ datasourceUrl: resolveDatabaseUrl(raw) }]);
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
