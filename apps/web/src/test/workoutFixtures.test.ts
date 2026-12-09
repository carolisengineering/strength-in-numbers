import { describe, expect, it } from "vitest";

import { OUTBOX_OP_KINDS, OutboxOpSchema, type OutboxOp } from "../features/workouts/outbox/ops";
import { makeOutboxOp } from "./workoutFixtures";

describe("minor 1176 — makeOutboxOp's defaults are real ops", () => {
  // The schema drops unknown keys, so `toEqual` also catches a stray field.
  it.each([...OUTBOX_OP_KINDS] as OutboxOp["kind"][])("minor 1176: the %s default parses through OutboxOpSchema unchanged", (kind) => {
    const op = makeOutboxOp(kind);
    expect(OutboxOpSchema.parse(op)).toEqual(op);
  });
});
