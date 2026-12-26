import { describe, expect, it } from "vitest";

import { makeSet } from "../../../test/workoutFixtures";
import type { OutboxOp } from "./ops";
import { parseTabMessage } from "./tabMessages";

const KEY = "30000000-0000-4000-8000-000000000001";
const op: OutboxOp = {
  id: "op-1",
  workoutId: "w",
  workoutExerciseId: "we",
  userId: "u1",
  status: "sending",
  attempted: true,
  attempts: 1,
  nextAttemptAt: 0,
  enqueuedAt: 0,
  kind: "create",
  target: { clientGeneratedId: KEY },
  body: { clientGeneratedId: KEY, reps: 5, isComplete: true },
};

describe("06.6 — the channel's messages are parsed, never trusted", () => {
  it("reads every hand-off message and an outcome with the server's row", () => {
    for (const type of ["handoff", "handoff-ack", "sender-hidden", "retry", "active-changed"]) expect(parseTabMessage({ type })).toEqual({ type });
    expect(parseTabMessage({ type: "exercise-removed", workoutExerciseId: "we" })).toEqual({ type: "exercise-removed", workoutExerciseId: "we" });
    const row = makeSet({ clientGeneratedId: KEY });
    expect(parseTabMessage(structuredClone({ type: "synced", op, row }))).toMatchObject({ type: "synced", op: { id: "op-1" }, row: { id: row.id } });
    expect(parseTabMessage({ type: "discarded", ops: [op] })).toMatchObject({ type: "discarded", ops: [{ id: "op-1" }] });
  });

  it.each([
    ["an unknown type", { type: "takeover" }],
    ["no type", { op }],
    ["not an object", "handoff"],
    ["null", null],
    ["a malformed op", { type: "failed", op: { ...op, kind: "lap" } }],
    ["a malformed row", { type: "synced", op, row: { id: 3 } }],
    ["an empty exercise id", { type: "exercise-removed", workoutExerciseId: "" }],
  ])("drops %s", (_name, value) => {
    expect(parseTabMessage(value)).toBeNull();
  });
});
