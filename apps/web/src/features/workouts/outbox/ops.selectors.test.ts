import { describe, expect, it } from "vitest";

import { isOrphanedOp, opsOfWorkout, type FinishOp, type OutboxOp } from "./ops";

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

  it("with a finish on another workout it is", () => {
    const op = setOp();
    expect(isOrphanedOp(op, { ops: [op, finishOp("other")] })).toBe(true);
  });

  it("a section op (no workoutExerciseId) is not", () => {
    const op = roundOp();
    expect(isOrphanedOp(op, { ops: [op] })).toBe(false);
  });
});
