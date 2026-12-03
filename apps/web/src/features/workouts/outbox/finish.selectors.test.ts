import { describe, expect, it } from "vitest";

import { finishRefusal, isOwnNotFound } from "./finish";
import type { FinishOp, OpFailure } from "./ops";

const finish = (failure?: OpFailure): FinishOp => ({
  id: "f1",
  workoutId: "w",
  userId: "u",
  status: "failed",
  attempted: true,
  attempts: 1,
  nextAttemptAt: 0,
  enqueuedAt: 0,
  kind: "finish",
  body: { endedAt: "2026-11-08T10:15:00.000Z" },
  meta: { startedAt: "2026-11-08T09:00:00.000Z", exerciseCount: 3, setCount: 12, endedEarly: false, unloggedPlannedSets: 0, hadPlannedDuration: false },
  ...(failure ? { failure } : {}),
});
const failure = (over: Partial<OpFailure>): OpFailure => ({ status: 409, type: "conflict", requestId: null, ...over });

describe("refactor 8a — finishRefusal, why a finish was refused", () => {
  it("blocked by another op, with a failed set to point at, is blocked", () => {
    expect(finishRefusal(finish(failure({ status: 404, blockedBy: "op9" })), 2)).toBe("blocked");
  });

  it("Review Focus 4 — blocked by another op with no failed set left (minor 621) is other", () => {
    expect(finishRefusal(finish(failure({ status: 404, blockedBy: "op9" })), 0)).toBe("other");
  });

  it("a 409 incomplete-working-sets is incomplete", () => {
    expect(finishRefusal(finish(failure({ status: 409, type: "incomplete-working-sets" })), 0)).toBe("incomplete");
  });

  it("another 409 is other", () => {
    expect(finishRefusal(finish(failure({ status: 409, type: "workout-finished" })), 0)).toBe("other");
  });

  it("a 422 is clock", () => {
    expect(finishRefusal(finish(failure({ status: 422, type: "validation" })), 0)).toBe("clock");
  });

  it("anything else, or no failure, is other", () => {
    expect(finishRefusal(finish(failure({ status: 500, type: "server" })), 3)).toBe("other");
    expect(finishRefusal(finish(), 3)).toBe("other");
  });
});

describe("refactor 8a — isOwnNotFound, a 404 that was the finish's own answer", () => {
  it("an own 404 is true", () => {
    expect(isOwnNotFound(failure({ status: 404, type: "not-found" }))).toBe(true);
  });

  it("Review Focus 5 — a 404 inherited through blockedBy is false: the workout is still live", () => {
    expect(isOwnNotFound(failure({ status: 404, type: "not-found", blockedBy: "op9" }))).toBe(false);
  });

  it("a 409, or no failure, is false", () => {
    expect(isOwnNotFound(failure({ status: 409 }))).toBe(false);
    expect(isOwnNotFound(undefined)).toBe(false);
  });
});
