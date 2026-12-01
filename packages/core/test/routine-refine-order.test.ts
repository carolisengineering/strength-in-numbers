import { expect, it } from "vitest";
import { RoutineWriteSchema } from "../src/dto/routine.js";

/**
 * Refactor PR 2b — the routine refinement split into four rule functions must report issues in today's order: rep
 * pairs, then the one-form rule and row pairs, then supersets, then sections. A 422 body lists them in this order.
 */
const EX = "0190f6c2-0000-7000-8000-00000000000a";

it("a routine body breaking every rule set lists its issues in today's order", () => {
  const body = {
    name: "Order",
    sections: [
      { key: "a", name: "A" },
      { key: "a", name: "A again" },
    ],
    items: [
      { exerciseId: EX, targetRepsLow: 8 },
      { exerciseId: EX, targetSets: 3, sets: [{ repsLow: 10, repsHigh: 5 }, { weight: 20 }] },
      { exerciseId: EX, supersetGroup: 7 },
      { exerciseId: EX, sectionKey: "nowhere" },
      { exerciseId: EX, sectionKey: "a", supersetGroup: 2 },
      { exerciseId: EX, supersetGroup: 2 },
    ],
  };
  const result = RoutineWriteSchema.safeParse(body);
  expect(result.success).toBe(false);
  expect(result.error!.issues.map((i) => [i.path.join("."), i.message])).toEqual(PINNED);
});

/** Today's output, pasted from a run before the split. */
const PINNED: [string, string][] = [
  ["items.0.targetRepsHigh", "required when targetRepsLow is set"],
  ["items.1.sets", "send either sets or the quick-line fields (targetSets, targetRepsLow, targetRepsHigh), not both"],
  ["items.1.sets.0.repsLow", "must be at most repsHigh"],
  ["items.1.sets.1.weightUnit", "required when weight is set"],
  ["items.2.supersetGroup", "a superset group needs at least 2 members"],
  ["sections.1.key", "must be unique within the routine"],
  ["items.3.sectionKey", "must name a section declared in sections"],
  ["items.5.sectionKey", "list loose exercises first, then each section in order"],
  ["items.5.supersetGroup", "a superset can't span sections"],
];
