import { Prisma, type PrismaClient } from "@prisma/client";
import type { ExerciseRepository } from "../../src/repositories/exercise.js";
import type { WorkoutRepository } from "../../src/repositories/workout.js";
import { createWorkoutRepository } from "../../src/repositories/workout.prisma.js";
import { FakeExerciseRepository } from "./fakes.js";

/**
 * Scripted stand-ins for the Prisma client in the repository unit tests: each records the tagged-template SQL it is
 * sent (as `Prisma.sql` would send it: nested fragments flattened, minor 1025) and answers from a script the test
 * queued. Like the real client, a call never throws: a missing or queued error comes back as a rejected promise
 * (minor 924).
 *
 * `$queryRaw`, `$executeRaw` and `$transaction` are arrow-function properties, not methods: a repository may call
 * them unbound, as it could on the real client.
 */
export abstract class ScriptedClient {
  protected abstract record(sql: string, values: unknown[]): void;
  $transaction = async <T>(fn: (tx: this) => Promise<T>): Promise<T> => fn(this);

  /** Minor 1025: the statement's text and bound values as Prisma would send them, nested `Prisma.sql` flattened. */
  protected statement(strings: TemplateStringsArray, values: unknown[]): { sql: string; values: unknown[] } {
    const sql = Prisma.sql(strings, ...values);
    return { sql: sql.sql, values: sql.values };
  }
}

/** What `$executeRaw` resolves to: a fixed row count, or (`"count"`) the number of `$executeRaw` calls so far. */
export type ExecuteReturns = 0 | 1 | "count";

/**
 * The rows-queue kind. Every call is recorded in `calls` as `{ sql, values }`. `$queryRaw` answers from the queue
 * (`queueRows`, or `queueError` to reject); `$executeRaw` never uses it and resolves to `executeReturns`.
 */
export class ScriptedPrisma extends ScriptedClient {
  calls: { sql: string; values: unknown[] }[] = [];
  private readonly queue: Array<() => unknown[] | Promise<never>> = [];
  private readonly executeReturns: ExecuteReturns;
  /** The `$executeRaw` calls so far, counted only in `"count"` mode, the one that reads it (minor 930). */
  private executeCount = 0;

  constructor(opts: { executeReturns?: ExecuteReturns } = {}) {
    super();
    this.executeReturns = opts.executeReturns ?? 0;
  }

  queueRows(rows: unknown[]): void {
    this.queue.push(() => rows);
  }

  queueError(error: unknown): void {
    this.queue.push(() => Promise.reject(error));
  }

  /** A subclass's answer to a statement without using the queue; `undefined` means "take the next queued one". */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the hook's parameter, read by subclasses
  protected answer(sql: string): unknown[] | undefined {
    return undefined;
  }

  protected record(sql: string, values: unknown[]): void {
    this.calls.push({ sql, values });
  }

  $queryRaw = (strings: TemplateStringsArray, ...rawValues: unknown[]): Promise<unknown[]> => {
    const { sql, values } = this.statement(strings, rawValues);
    this.record(sql, values);
    const answered = this.answer(sql);
    if (answered !== undefined) return Promise.resolve(answered);
    const next = this.queue.shift();
    if (!next) return Promise.reject(new Error(`ScriptedPrisma: no queued response for: ${sql}`));
    return Promise.resolve(next());
  };

  $executeRaw = (strings: TemplateStringsArray, ...rawValues: unknown[]): Promise<number> => {
    const { sql, values } = this.statement(strings, rawValues);
    this.record(sql, values);
    if (this.executeReturns !== "count") return Promise.resolve(this.executeReturns);
    this.executeCount += 1;
    return Promise.resolve(this.executeCount);
  };
}

const ROUTINE_LOCK = /^\s*SELECT r\.id FROM "routine" r\b/;

/**
 * Spec 09.3 §6.2: every live finish attempt first locks its one-off routine, if any. The tests' workouts come from
 * no one-off, so that lock matches nothing: it is answered with `[]` and needs no queued row. The statement must start
 * with the lock's own SELECT: one that only contains it takes its queued answer (minor 1210).
 */
export class RoutineLockAwarePrisma extends ScriptedPrisma {
  protected override answer(sql: string): unknown[] | undefined {
    return ROUTINE_LOCK.test(sql) && sql.includes("FOR UPDATE") ? [] : undefined;
  }
}

/**
 * The answer-queue kind. Each call's SQL is recorded in `calls` and its values in the parallel `values`; both raw
 * calls take their answer from the queue (`queue_`, which chains).
 */
export class QueuedPrisma extends ScriptedClient {
  calls: string[] = [];
  values: unknown[][] = [];
  private readonly queue: unknown[] = [];

  queue_(answer: unknown): this {
    this.queue.push(answer);
    return this;
  }

  protected record(sql: string, values: unknown[]): void {
    this.calls.push(sql);
    this.values.push(values);
  }

  private next(strings: TemplateStringsArray, rawValues: unknown[]): Promise<unknown> {
    const { sql, values } = this.statement(strings, rawValues);
    this.record(sql, values);
    if (this.queue.length === 0) return Promise.reject(new Error(`ScriptedPrisma: no queued response for: ${sql}`));
    return Promise.resolve(this.queue.shift());
  }

  $queryRaw = (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown> => this.next(strings, values);

  $executeRaw = (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown> => this.next(strings, values);
}

/**
 * Minor 929: what `workoutRepoOver` accepts, the raw calls a repository makes. Named apart from `src/db/scoped.ts`'s
 * `RawClient`. Property types, so parameters are checked strictly; a `ScriptedClient`'s `$transaction` fits.
 */
export interface RawStub {
  $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>;
  $executeRaw: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>;
  $transaction?: <T>(fn: (tx: unknown) => Promise<T>) => Promise<T>;
}

/** The workout repository over a scripted client, with a fake exercise repository unless the test passes its own. */
export function workoutRepoOver(
  stub: RawStub,
  exercises: ExerciseRepository = new FakeExerciseRepository(),
): WorkoutRepository {
  return createWorkoutRepository(stub as unknown as PrismaClient, exercises);
}
