import { describe, expect, it } from "vitest";
import {
  newOp,
  resetQueued,
  unsavedBy,
  unsavedNotes,
  unsavedSets,
  unsavedTimerEntries,
  type CreateOp,
  type NoteOp,
  type OutboxOp,
  type RoundOp,
} from "./ops";

/** Refactor PR 3a — the outbox's repeated shapes, one definition each. */
const KEY = "30000000-0000-4000-8000-000000000001";
let n = 0;
const base = (over: Record<string, unknown> = {}) => ({
  id: `op-${++n}`, workoutId: "w", workoutExerciseId: "we", userId: "u", status: "queued" as const,
  attempted: false, attempts: 0, nextAttemptAt: 0, enqueuedAt: 0, ...over,
});
const failed = { status: "failed" as const, failure: { status: 500, type: "t", requestId: null } };
const create = (over: Record<string, unknown> = {}): CreateOp => ({
  ...base(), kind: "create", target: { clientGeneratedId: KEY },
  body: { clientGeneratedId: KEY, weight: 60, weightUnit: "kg", reps: 8, isComplete: true }, ...over,
} as CreateOp);
const note = (we: string, over: Record<string, unknown> = {}): NoteOp => ({ ...base({ workoutExerciseId: we }), kind: "note", body: { notes: "x" }, ...over } as NoteOp);
const round = (sectionId: string, r: number, over: Record<string, unknown> = {}): RoundOp =>
  ({
    id: `op-${++n}`, workoutId: "w", userId: "u", status: "queued", attempted: false, attempts: 0, nextAttemptAt: 0,
    enqueuedAt: 0, kind: "round", sectionId, round: r, body: { seconds: 60 }, ...over,
  }) as RoundOp;

describe("unsavedBy", () => {
  it("gives each of the three unsaved counts for a mixed queue", () => {
    const ops: OutboxOp[] = [
      create(),
      create({ ...failed }),
      note("we1"),
      note("we1"),
      note("we2", { ...failed }),
      note("other", { workoutId: "w2" }),
      round("s1", 1),
      round("s1", 2, { ...failed }),
      round("s2", 1),
    ];
    expect(unsavedSets(ops, "w", {})).toEqual({ pending: 0, failed: 1 });
    expect(unsavedNotes(ops, "w")).toEqual({ pending: 1, failed: 1 });
    expect(unsavedTimerEntries(ops, "w")).toEqual({ pending: 2, failed: 1 });
    expect(unsavedBy(ops, "w", (op) => (op.kind === "note" ? op.workoutExerciseId : null))).toEqual({ pending: 1, failed: 1 });
  });
});

describe("resetQueued", () => {
  it("sets exactly the fields the reset literal set, and keeps every other", () => {
    const op = create({ ...failed, attempted: true, attempts: 3, nextAttemptAt: 99 });
    const literal = { ...op, status: "queued" as const, attempted: false, attempts: 0, nextAttemptAt: 500, failure: undefined };
    expect(resetQueued(op, 500)).toStrictEqual(literal);
    expect(Object.keys(resetQueued(op, 500))).toEqual(Object.keys(literal));
  });
});

describe("newOp", () => {
  it("gives the fields every op builder writes in common", () => {
    expect(newOp({ id: "i", workoutId: "w", userId: "u" }, 1234)).toStrictEqual({
      id: "i",
      workoutId: "w",
      userId: "u",
      status: "queued",
      attempted: false,
      attempts: 0,
      nextAttemptAt: 1234,
      enqueuedAt: 1234,
    });
  });
});
