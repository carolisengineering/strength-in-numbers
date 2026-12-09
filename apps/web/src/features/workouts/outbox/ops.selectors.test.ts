import { describe, expect, expectTypeOf, it } from "vitest";

import { isExerciseOp, isOrphanedOp, opsGoneFrom, opsOfWorkout, type FinishOp, type OutboxOp } from "./ops";

let n = 0;
const common = (workoutId = "w") => ({
  id: `op-${++n}`,
  workoutId,
  userId: "u",
  status: "queued" as const,
  attempted: false,
  attempts: 0,
  nextAttemptAt: 0,
  enqueuedAt: 0,
});
const setOp = (workoutId = "w"): OutboxOp => ({ ...common(workoutId), workoutExerciseId: "we", kind: "update", target: { setId: "s1" }, body: { reps: 9 } });
const noteOp = (workoutId = "w"): OutboxOp => ({ ...common(workoutId), workoutExerciseId: "we", kind: "note", body: { notes: "Pause" } });
const roundOp = (workoutId = "w"): OutboxOp => ({ ...common(workoutId), sectionId: "s1", kind: "round", round: 1, body: { seconds: 60 } });
const finishOp = (workoutId = "w", status: FinishOp["status"] = "queued"): FinishOp => ({
  ...common(workoutId),
  status,
  kind: "finish",
  body: { endedAt: "2026-11-08T10:15:00.000Z" },
  meta: { startedAt: "2026-11-08T09:00:00.000Z", exerciseCount: 3, setCount: 12, endedEarly: false, unloggedPlannedSets: 0, hadPlannedDuration: false },
});

describe("refactor 8a — opsOfWorkout", () => {
  it("keeps the ops of one workout, in order", () => {
    const a1 = setOp("a");
    const b1 = noteOp("b");
    const a2 = roundOp("a");
    const a3 = finishOp("a");
    expect(opsOfWorkout([a1, b1, a2, a3], "a")).toEqual([a1, a2, a3]);
    expect(opsOfWorkout([a1, b1], "c")).toEqual([]);
  });
});

describe("refactor 8a — isOrphanedOp, BL-35's discard rule for a 404'd op", () => {
  it("a set op with no finish waiting is orphaned", () => {
    const op = setOp();
    expect(isOrphanedOp(op, { ops: [op] })).toBe(true);
  });

  it("a note op with no finish waiting is orphaned", () => {
    const op = noteOp();
    expect(isOrphanedOp(op, { ops: [op] })).toBe(true);
  });

  it("with an unfailed finish on the same workout it is not", () => {
    const op = setOp();
    expect(isOrphanedOp(op, { ops: [op, finishOp("w", "queued")] })).toBe(false);
    expect(isOrphanedOp(op, { ops: [op, finishOp("w", "sending")] })).toBe(false);
  });

  it("with a failed finish on the same workout it is", () => {
    const op = setOp();
    expect(isOrphanedOp(op, { ops: [op, finishOp("w", "failed")] })).toBe(true);
  });

  it("#411: with a finish failed because an op of its workout blocked it, it is not (the finish still waits, 06.7 AC6)", () => {
    const op = setOp();
    const blocked: FinishOp = { ...finishOp("w", "failed"), failure: { status: 404, type: "not-found", requestId: null, blockedBy: op.id } };
    expect(isOrphanedOp(op, { ops: [op, blocked] })).toBe(false);
  });

  it("#411: once the op that blocked the finish has left the queue (discarded), the finish no longer waits and it is (final review)", () => {
    const op = setOp();
    const blocker = setOp();
    const blocked: FinishOp = { ...finishOp("w", "failed"), failure: { status: 422, type: "validation", requestId: null, blockedBy: blocker.id } };
    expect(isOrphanedOp(op, { ops: [op, blocker, blocked] })).toBe(false); // the blocker is still there: the finish waits
    expect(isOrphanedOp(op, { ops: [op, blocked] })).toBe(true);
  });

  it("with a finish on another workout it is", () => {
    const op = setOp();
    expect(isOrphanedOp(op, { ops: [op, finishOp("other")] })).toBe(true);
  });

  it("a section op (no workoutExerciseId) is not", () => {
    const op = roundOp();
    expect(isOrphanedOp(op, { ops: [op] })).toBe(false);
  });
});

describe("#411 — opsGoneFrom, the failed 404 ops a landed read lets go", () => {
  const failedAs = (status: number) => (op: OutboxOp): OutboxOp => ({ ...op, status: "failed", failure: { status, type: "not-found", requestId: null } });
  const failed404 = failedAs(404);
  const read = { id: "w", exercises: [{ id: "other" }] };

  it("names a failed 404 set op and note op whose exercise the read lacks", () => {
    const set = failed404(setOp());
    const note = failed404(noteOp());
    expect(opsGoneFrom(read, { ops: [set, note] })).toEqual([set.id, note.id]);
  });

  it("keeps an op whose exercise the read still lists", () => {
    const set = failed404(setOp());
    expect(opsGoneFrom({ id: "w", exercises: [{ id: "other" }, { id: "we" }] }, { ops: [set] })).toEqual([]);
  });

  it("keeps an op that failed with another status", () => {
    expect(opsGoneFrom(read, { ops: [failedAs(422)(setOp()), failedAs(503)(noteOp())] })).toEqual([]);
  });

  it("keeps an op of another workout", () => {
    expect(opsGoneFrom(read, { ops: [failed404(setOp("x"))] })).toEqual([]);
  });

  it("keeps every op while a finish waits on the workout", () => {
    const set = failed404(setOp());
    expect(opsGoneFrom(read, { ops: [set, finishOp("w")] })).toEqual([]);
    expect(opsGoneFrom(read, { ops: [set, finishOp("w", "failed")] })).toEqual([set.id]); // isOrphanedOp's rule
    const blocked: FinishOp = { ...finishOp("w", "failed"), failure: { status: 404, type: "not-found", requestId: null, blockedBy: set.id } };
    expect(opsGoneFrom(read, { ops: [set, blocked] })).toEqual([]); // the 404 itself blocked it: the finish still waits
  });

  it("keeps a queued or sending op", () => {
    const sending: OutboxOp = { ...setOp(), status: "sending" };
    expect(opsGoneFrom(read, { ops: [setOp(), sending] })).toEqual([]);
  });

  it("never names a section op", () => {
    expect(opsGoneFrom(read, { ops: [failed404(roundOp())] })).toEqual([]);
  });
});

describe("minor 907 — isExerciseOp guards, isOrphanedOp only answers", () => {
  it("minor 907: isExerciseOp is true for the set kinds and a note, false for a timer entry and a finish", () => {
    const deleteOp: OutboxOp = { ...common(), workoutExerciseId: "we", kind: "delete", target: { setId: "s1" }, body: null };
    const resultOp: OutboxOp = { ...common(), sectionId: "s1", kind: "result", body: null };
    expect(isExerciseOp(setOp())).toBe(true);
    expect(isExerciseOp(noteOp())).toBe(true);
    expect(isExerciseOp(deleteOp)).toBe(true);
    expect(isExerciseOp(roundOp())).toBe(false);
    expect(isExerciseOp(finishOp())).toBe(false);
    expect(isExerciseOp(resultOp)).toBe(false);
  });

  it("minor 907: a false answer leaves the op's type whole", () => {
    const op = setOp();
    if (isOrphanedOp(op, { ops: [op, finishOp("w")] })) throw new Error("a waiting finish keeps the op");
    expectTypeOf(op).toEqualTypeOf<OutboxOp>();
    expect(op.kind).toBe("update");
  });
});
