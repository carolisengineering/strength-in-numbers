import { describe, expect, it } from "vitest";

import { sectionsLeftOut } from "./messages";

describe("minor 1167 — the sections line names empty sections apart", () => {
  it.each([
    {
      names: ["Finisher"],
      emptyNames: ["Cooldown"],
      text: "Only the first 8 sections were kept. Left out, with their exercises: Finisher. Left out, with no exercises: Cooldown.",
    },
    {
      names: [],
      emptyNames: ["Cooldown", "Stretch"],
      text: "Only the first 8 sections were kept. Left out, with no exercises: Cooldown, Stretch.",
    },
  ])("minor 1167: $names and $emptyNames", ({ names, emptyNames, text }) => {
    expect(sectionsLeftOut(names, emptyNames)).toBe(text);
  });
});
