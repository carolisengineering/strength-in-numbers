import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Modality } from "@sin/core";
import { describe, expect, expectTypeOf, it } from "vitest";
import { ConfigError } from "../../src/config.js";
import {
  DatabaseLoginRejectedError,
  DatabaseMisconfiguredError,
  DatabaseUnreachableError,
  UnsafeDatabaseLoginError,
  type LoginFacts,
} from "../../src/db/login-check.js";
import * as errors from "../../src/errors/app-error.js";
import { AppError } from "../../src/errors/app-error.js";

/**
 * Refactor PR 4 — each error class states its problem (status, slug, title) once, statically, and every instance still
 * carries the three as own fields, in the same key order as before (pino's error serializer logs own keys in order).
 */
type AnyClass = new (...args: never[]) => AppError;
const ARGS: Record<string, unknown[]> = {
  InvalidTokenError: ["x"],
  AuthUnavailableError: ["x"],
  ValidationError: [[]],
  ExerciseTypeLockedError: ["weight_reps", "bodyweight_reps"],
  WorkoutWouldBeEmptyError: ["w-1"],
  NotReadyError: ["readiness check failed"],
};
const subclasses = Object.entries(errors as Record<string, unknown>).filter(
  (e): e is [string, AnyClass] => typeof e[1] === "function" && e[1] !== AppError && (e[1] as AnyClass).prototype instanceof AppError,
);

describe("every AppError subclass", () => {
  it("is found (the module exports more than a handful)", () => {
    expect(subclasses.length).toBeGreaterThan(30);
  });

  it.each(subclasses)("%s states its problem statically and carries it as own fields", (name, Class) => {
    const problem = (Class as unknown as { problem?: { status: number; slug: string; title: string } }).problem;
    expect(problem).toBeDefined();
    const instance = new (Class as new (...args: unknown[]) => AppError)(...(ARGS[name] ?? []));
    expect({ status: instance.status, slug: instance.slug, title: instance.title }).toEqual(problem);
    for (const key of ["status", "slug", "title", "publicDetail"]) expect(Object.hasOwn(instance, key)).toBe(true);
    expect(Object.keys(JSON.parse(JSON.stringify(instance)))).toEqual(expect.arrayContaining(["status", "slug", "title"]));
    // Today's own-key order: the base's fields, then the problem, then the subclass's own.
    expect(Object.keys(instance).slice(0, 6)).toEqual(["fieldErrors", "name", "status", "slug", "title", "publicDetail"]);
  });
});

describe("minors 881 and 879", () => {
  it("minor 881: NotReadyError is one of the subclasses checked", () => {
    expect(subclasses.map(([n]) => n)).toContain("NotReadyError");
  });

  it("minor 879: ExerciseTypeLockedError's modalities are never null", () => {
    const e = new errors.ExerciseTypeLockedError("weight_reps", "bodyweight_reps");
    expectTypeOf(e.fromModality).toEqualTypeOf<Modality>();
    expectTypeOf(e.toModality).toEqualTypeOf<Modality>();
  });
});

describe("the startup refusals", () => {
  const facts = { role: "neondb_owner" } as unknown as LoginFacts;
  it("keep their exact messages and stay ConfigErrors", () => {
    const cases: [Error, string][] = [
      [
        new UnsafeDatabaseLoginError(facts, "superuser"),
        'Refusing to start: the database login "neondb_owner" can bypass row-level security (superuser). The API must connect as the restricted application login (see docs/runbooks/first-deploy.md, RLS rollout). Maintenance commands use OWNER_DATABASE_URL.',
      ],
      [
        new DatabaseLoginRejectedError(),
        "Refusing to start: the database rejected the login (authentication failed or login not permitted). On a fresh database give the restricted login its password: pnpm --filter @sin/api run db:app-role (docs/runbooks/first-deploy.md, RLS rollout).",
      ],
      [new DatabaseMisconfiguredError("missing-database"), "Refusing to start: the database named in DATABASE_URL does not exist (docs/runbooks/first-deploy.md)."],
      [new DatabaseMisconfiguredError("invalid-url"), "Refusing to start: DATABASE_URL is not a valid database URL."],
      [new DatabaseUnreachableError(20, "P1001"), "Refusing to start: could not reach the database within 20 s (P1001)."],
    ];
    for (const [error, message] of cases) {
      expect(error.message).toBe(message);
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).issues).toEqual([message === cases[0]![1] ? "superuser" : message]);
    }
  });

  it("a plain ConfigError still lists its issues", () => {
    expect(new ConfigError(["A", "B"]).message).toBe("Invalid configuration:\n  - A\n  - B");
  });
});

/** Final review: the base constructor reads the class's own `problem`, so a class without one fails at once, by name. */
describe("a subclass without its own static problem", () => {
  it("fails at construction, naming itself", () => {
    class MissingProblemError extends AppError {
      readonly publicDetail = "x";
    }
    expect(() => new MissingProblemError("m")).toThrow("MissingProblemError has no static `problem` of its own");
  });

  it("is found nowhere in src: every `extends AppError` declares one", () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : n.endsWith(".ts") ? [join(dir, n)] : []));
    const missing: string[] = [];
    let found = 0;
    for (const file of walk(fileURLToPath(new URL("../../src", import.meta.url)))) {
      for (const m of readFileSync(file, "utf8").matchAll(/class (\w+) extends AppError \{([\s\S]*?)\n\}/g)) {
        found++;
        if (!m[2]!.includes("static override readonly problem")) missing.push(m[1]!);
      }
    }
    expect(found).toBeGreaterThan(32);
    expect(missing).toEqual([]);
  });
});
