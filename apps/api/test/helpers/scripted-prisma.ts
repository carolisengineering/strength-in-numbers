import type { PrismaClient } from "@prisma/client";
import type { ExerciseRepository } from "../../src/repositories/exercise.js";
import type { WorkoutRepository } from "../../src/repositories/workout.js";
import { createWorkoutRepository } from "../../src/repositories/workout.prisma.js";
import { FakeExerciseRepository } from "./fakes.js";

/**
 * Scripted stand-ins for the Prisma client in the repository unit tests: each records the tagged-template SQL it is
 * sent (the template's text joined with `?`) and answers from a script the test queued.
 *
 * `$queryRaw`, `$executeRaw` and `$transaction` are arrow-function properties, not methods: a repository may call
 * them unbound, as it could on the real client.
 */
export abstract class ScriptedClient {
  protected abstract record(sql: string, values: unknown[]): void;
  $transaction = async <T>(fn: (tx: this) => Promise<T>): Promise<T> => fn(this);
}

/** What `$executeRaw` resolves to: a fixed row count, or the number of `$executeRaw` calls so far. */
export type ExecuteReturns = 0 | 1 | "count";

/**
 * The rows-queue kind. Every call is recorded in `calls` as `{ sql, values }`. `$queryRaw` answers from the queue
 * (`queueRows`, or `queueError` to throw); `$executeRaw` never uses it and resolves to `executeReturns`.
 */
export class ScriptedPrisma extends ScriptedClient {
  calls: { sql: string; values: unknown[] }[] = [];
  private readonly queue: Array<() => unknown[]> = [];
  private readonly executeReturns: ExecuteReturns;
  private executeCount = 0;

  constructor(opts: { executeReturns?: ExecuteReturns } = {}) {
    super();
    this.executeReturns = opts.executeReturns ?? 0;
  }

  queueRows(rows: unknown[]): void {
    this.queue.push(() => rows);
  }

  queueError(error: unknown): void {
    this.queue.push(() => {
      throw error;
    });
  }

  /** A subclass's answer to a statement without using the queue; `undefined` means "take the next queued one". */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the hook's parameter, read by subclasses
  protected answer(sql: string): unknown[] | undefined {
    return undefined;
  }

  protected record(sql: string, values: unknown[]): void {
    this.calls.push({ sql, values });
  }

  $queryRaw = (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]> => {
    const sql = strings.join("?");
    this.record(sql, values);
    const answered = this.answer(sql);
    if (answered !== undefined) return Promise.resolve(answered);
    const next = this.queue.shift();
    if (!next) throw new Error("ScriptedPrisma: no queued response");
    return Promise.resolve(next());
  };

  $executeRaw = (strings: TemplateStringsArray, ...values: unknown[]): Promise<number> => {
    this.record(strings.join("?"), values);
    this.executeCount += 1;
    return Promise.resolve(this.executeReturns === "count" ? this.executeCount : this.executeReturns);
  };
}

/**
 * Spec 09.3 §6.2: every live finish attempt first locks its one-off routine, if any. The tests' workouts come from
 * no one-off, so that lock matches nothing: it is answered with `[]` and needs no queued row.
 */
export class RoutineLockAwarePrisma extends ScriptedPrisma {
  protected override answer(sql: string): unknown[] | undefined {
    return sql.includes('FROM "routine" r') && sql.includes("FOR UPDATE") ? [] : undefined;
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

  private next(strings: TemplateStringsArray, values: unknown[]): unknown {
    const sql = strings.join("?");
    this.record(sql, values);
    if (this.queue.length === 0) throw new Error(`ScriptedPrisma: no queued response for: ${sql}`);
    return this.queue.shift();
  }

  $queryRaw = (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown> =>
    Promise.resolve(this.next(strings, values));

  $executeRaw = (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown> =>
    Promise.resolve(this.next(strings, values));
}

/** The workout repository over a scripted client, with a fake exercise repository unless the test passes its own. */
export function workoutRepoOver(
  stub: object,
  exercises: ExerciseRepository = new FakeExerciseRepository(),
): WorkoutRepository {
  return createWorkoutRepository(stub as unknown as PrismaClient, exercises);
}
