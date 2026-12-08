import { describe, expect, it } from "vitest";

import { ALL_FIXED, REFUSED_OTHER, refusedBlocked, refusedIncomplete } from "./messages";
import { refusedDetailFor } from "./refusedDetail";
import { START_CLOCK_MESSAGE } from "./useBeginWorkout";

const input = { rereadDone: false, flagged: 0, flagsSet: 0, flagsDrawn: false, online: true, refusedRows: 0, refusedSets: 0 };

describe("minor 692 — offline, an incomplete refusal still says to tap Finish again", () => {
  it("before the re-read lands: offline says to check and tap Finish again; online the lead stands alone (minor 638)", () => {
    expect(refusedDetailFor({ ...input, kind: "incomplete", online: false })).toBe(REFUSED_OTHER);
    expect(refusedDetailFor({ ...input, kind: "incomplete", online: true })).toBeNull();
  });

  it("once the re-read lands, the flagged count wins, with or without signal", () => {
    for (const online of [true, false]) {
      expect(refusedDetailFor({ ...input, kind: "incomplete", rereadDone: true, flagged: 2, flagsSet: 2, flagsDrawn: true, online })).toBe(
        refusedIncomplete(2),
      );
      expect(refusedDetailFor({ ...input, kind: "incomplete", rereadDone: true, flagged: 0, flagsSet: 0, online })).toBe(REFUSED_OTHER);
    }
  });

  it("the other kinds read as before", () => {
    expect(refusedDetailFor({ ...input, kind: "clock" })).toBe(START_CLOCK_MESSAGE);
    expect(refusedDetailFor({ ...input, kind: "other" })).toBe(REFUSED_OTHER);
    expect(refusedDetailFor({ ...input, kind: "blocked", refusedRows: 2, refusedSets: 2 })).toBe(refusedBlocked(2, 2));
  });
});

describe("06.7 AC29 — minor 697: the banner counts refused rows", () => {
  it("a refused note among them makes them things", () => {
    expect(refusedBlocked(3, 2)).toBe("3 things couldn't be saved. Fix or discard them, then tap Finish again.");
    expect(refusedBlocked(1, 0)).toBe("1 thing couldn't be saved. Fix or discard it, then tap Finish again.");
  });

  it("Review Focus 1: a sets-only refusal reads exactly as today", () => {
    expect(refusedBlocked(2, 2)).toBe("2 sets couldn't be saved. Fix or discard them, then tap Finish again.");
    expect(refusedBlocked(1, 1)).toBe("1 set couldn't be saved. Fix or discard it, then tap Finish again.");
  });

  it("the blocked kind passes both counts", () => {
    expect(refusedDetailFor({ ...input, kind: "blocked", refusedRows: 3, refusedSets: 2 })).toBe(refusedBlocked(3, 2));
  });
});

describe("#439 — the incomplete detail follows the live flags", () => {
  const landed = { ...input, kind: "incomplete" as const, rereadDone: true };

  it("counts the sets still flagged", () => {
    expect(refusedDetailFor({ ...landed, flagsSet: 3, flagged: 2, flagsDrawn: true })).toBe(refusedIncomplete(2));
  });

  it("says All fixed once every drawn flag is fixed", () => {
    expect(refusedDetailFor({ ...landed, flagsSet: 3, flagged: 0, flagsDrawn: true })).toBe(ALL_FIXED);
  });

  it("before the flagged sets are drawn (the re-read's rows a commit behind), the lead stands alone", () => {
    expect(refusedDetailFor({ ...landed, flagsSet: 3, flagged: 0, flagsDrawn: false })).toBeNull();
  });

  it("minor 1079: flags not yet drawn count nothing — the lead alone", () => {
    expect(refusedDetailFor({ ...landed, flagsSet: 2, flagged: 1, flagsDrawn: false })).toBeNull();
  });

  it("a re-read that flagged nothing still says to check and tap Finish again", () => {
    expect(refusedDetailFor({ ...landed, flagsSet: 0, flagged: 0, flagsDrawn: false })).toBe(REFUSED_OTHER);
  });
});
