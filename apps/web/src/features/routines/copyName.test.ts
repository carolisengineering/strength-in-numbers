import { describe, expect, it } from "vitest";

import { makeRoutine, routineId } from "../../test/workoutFixtures";
import { copyName } from "./copyName";
import { firstFreeName } from "./freeName";

const named = (...names: string[]) => names.map((name, i) => makeRoutine({ id: routineId(i + 10), name }));

describe("10.10 AC3 — the copy's name", () => {
  it('is "{name} (copy)" when nothing else has it', () => {
    expect(copyName("Push day", [])).toBe("Push day (copy)");
    expect(copyName("Push day", named("Push day"))).toBe("Push day (copy)");
  });

  it('takes the first free "(copy N)", compared trimmed and without case', () => {
    expect(copyName("Push day", named("Push day (copy)"))).toBe("Push day (copy 2)");
    expect(copyName("Push day", named("push day (COPY)", " Push day (copy 2) "))).toBe("Push day (copy 3)");
  });

  it("a copy's own name counts on instead of adding another (copy) (#450)", () => {
    expect(copyName("Push day (copy)", named("Push day", "Push day (copy)"))).toBe("Push day (copy 2)");
    expect(copyName("Push day (copy 2)", named("Push day (copy)", "Push day (copy 2)"))).toBe("Push day (copy 3)");
    expect(copyName("Push day (Copy)", named("Push day (Copy)"))).toBe("Push day (copy 2)");
    expect(copyName("Push day (copy) extra", named("Push day (copy) extra"))).toBe("Push day (copy) extra (copy)");
  });

  it("never takes the source's own name, even when the list lacks it (#450 review)", () => {
    expect(copyName("Push A (copy)", [])).toBe("Push A (copy 2)");
    expect(copyName("Push A (copy 3)", [])).toBe("Push A (copy)");
  });

  it("keeps a long number that is part of the name (#450 review)", () => {
    expect(copyName("Block (copy 2024)", named("Block (copy 2024)"))).toBe("Block (copy 2024) (copy)");
  });

  it("cuts a 78-character name so the suffix fits in 80", () => {
    const result = copyName("x".repeat(78), []);
    expect(result).toBe(`${"x".repeat(73)} (copy)`);
    expect(result.length).toBeLessThanOrEqual(80);
  });

  it("never splits a multi-code-point emoji at the cut", () => {
    // The thumbs-up with a skin tone is four code units, at 71–74, counted from zero: a cut at 73 would land inside it.
    const name = `${"a".repeat(71)}👍🏽${"b".repeat(5)}`;
    expect(name.length).toBe(80);
    expect(copyName(name, [])).toBe(`${"a".repeat(71)} (copy)`);
  });

  it('cuts "(copy 10)" to fit as well', () => {
    // The names copies 1–9 took: each base cut so its own suffix fits.
    const taken = named(`${"y".repeat(73)} (copy)`, ...Array.from({ length: 8 }, (_, i) => `${"y".repeat(71)} (copy ${i + 2})`));
    const result = copyName("y".repeat(78), taken);
    expect(result).toBe(`${"y".repeat(70)} (copy 10)`);
  });
});

describe("10.10 AC3 — firstFreeName, shared with Spec 10.9", () => {
  it("tries each suffix in turn and keeps the name whole when it fits", () => {
    const plain = (n: number) => (n === 1 ? "" : ` (${n})`);
    expect(firstFreeName("Legs", [], plain)).toBe("Legs");
    expect(firstFreeName("Legs", ["legs", "LEGS (2)"], plain)).toBe("Legs (3)");
  });
});

describe("minor 1111 — any whitespace before (copy) is part of the suffix", () => {
  it("minor 1111: a doubled space before (copy) counts on from the base", () => {
    expect(copyName("Push A  (copy)", named("Push A  (copy)", "Push A (copy)"))).toBe("Push A (copy 2)");
    expect(copyName("Push A \t(copy 2)", [])).toBe("Push A (copy)");
  });

  it("Review Focus 4: a name that is only a suffix keeps it", () => {
    expect(copyName("(copy)", [])).toBe("(copy) (copy)");
  });
});

describe("minor 1156 — any whitespace inside (copy n)", () => {
  it("minor 1156: two spaces or a tab before n still drop the suffix", () => {
    expect(copyName("Push A (copy  2)", named("Push A"))).toBe("Push A (copy)");
    expect(copyName("Push A (copy\t2)", named("Push A"))).toBe("Push A (copy)");
  });

  it("Review Focus 4: a long number stays part of the name with any spacing", () => {
    expect(copyName("Block (copy  2024)", named("Block (copy  2024)"))).toBe("Block (copy  2024) (copy)");
  });
});
