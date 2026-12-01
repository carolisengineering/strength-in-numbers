import { describe, expect, it } from "vitest";
import { HevyIdSchema, PLANNED_REPS_MAX, PLANNED_REPS_MIN, REST_SECONDS_MAX, TzOffsetMinutesSchema } from "../src/index.js";

/** Refactor PR 2b — the routine limits and two shared schemas, exported once from the barrel. */
describe("limits from their constants", () => {
  it("names the planned-rep and rest bounds", () => {
    expect(PLANNED_REPS_MIN).toBe(1);
    expect(PLANNED_REPS_MAX).toBe(100);
    expect(REST_SECONDS_MAX).toBe(900);
  });

  it("TzOffsetMinutesSchema is the -720..840 whole-minute range", () => {
    expect(TzOffsetMinutesSchema.safeParse(-720).success).toBe(true);
    expect(TzOffsetMinutesSchema.safeParse(840).success).toBe(true);
    expect(TzOffsetMinutesSchema.safeParse(-721).success).toBe(false);
    expect(TzOffsetMinutesSchema.safeParse(841).success).toBe(false);
  });

  it("HevyIdSchema refuses an empty id", () => {
    expect(HevyIdSchema.safeParse("").success).toBe(false);
    expect(HevyIdSchema.safeParse("abc123").success).toBe(true);
  });
});
