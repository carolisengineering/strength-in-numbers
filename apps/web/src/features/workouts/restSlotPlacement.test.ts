import { describe, expect, it } from "vitest";

import { restSlotPlacement } from "./restSlotPlacement";

/** `--rest-name-min-width` and `--rest-slot-width` are 6.5rem, the head's gap is `--space-3` (0.75rem). */
const at = (rootPx: number, headWidth: number) => restSlotPlacement({ headWidth, nameMin: 6.5 * rootPx, slotMin: 6.5 * rootPx, gap: 0.75 * rootPx });

describe("17.14 AC7 — the rest slot leaves the name's line only when they can't share it", () => {
  it("stays beside the name at a 16 px base on a 390 px phone", () => {
    expect(at(16, 294)).toBe("head");
  });

  it("stays beside the name at a 16 px base on a 320 px phone (224 ≥ 104 + 12 + 104)", () => {
    expect(at(16, 224)).toBe("head");
  });

  it("stays at exactly the sum, where the head's row doesn't wrap", () => {
    expect(at(16, 220)).toBe("head");
  });

  it("moves to the first measure's label line at 144% (252 < 149.5 + 17.25 + 149.5)", () => {
    expect(at(23, 252)).toBe("measure");
  });

  it("moves at 200%", () => {
    expect(at(32, 256)).toBe("measure");
  });

  it("stays beside the name before the head is measured (a zero or unknown width)", () => {
    expect(restSlotPlacement({ headWidth: 0, nameMin: 104, slotMin: 104, gap: 12 })).toBe("head");
    expect(restSlotPlacement({ headWidth: Number.NaN, nameMin: 104, slotMin: 104, gap: 12 })).toBe("head");
  });
});
