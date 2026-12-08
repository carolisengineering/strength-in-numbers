import type * as Core from "@sin/core";
import type { Exercise, HevyTemplate, HevyType } from "@sin/core";
import { describe, expect, it, vi } from "vitest";

const core = vi.hoisted(() => ({ normalizeCalls: 0 }));
vi.mock("@sin/core", async (importOriginal) => {
  const actual = await importOriginal<typeof Core>();
  return { ...actual, normalizeExerciseName: (name: string) => ((core.normalizeCalls += 1), actual.normalizeExerciseName(name)) };
});

import { exerciseId, makeExercise } from "../../../test/catalogFixtures";
import type { ExerciseFieldValues } from "../../catalog/ExerciseFields";
import { NEW_NAME_REQUIRED } from "../../catalog/newExerciseName";
import { decisionsOf, initialPairingCards, problemFor, setRule, validity, type PairingCard } from "./pairingCards";

// The choices a card's controls make (the screen writes them in place); fixtures for problemFor / decisionsOf.
const chooseExisting = (card: PairingCard, exercise: Exercise): PairingCard => ({ ...card, pickedId: exercise.id, selected: "picked" });
const chooseNew = (card: PairingCard): PairingCard => ({ ...card, selected: "new" });
const chooseSkip = (card: PairingCard): PairingCard => ({ ...card, selected: "skip" });
const setNewValue = (card: PairingCard, newValue: ExerciseFieldValues): PairingCard => ({ ...card, newValue });

const tpl = (id: string, title: string, type: HevyType | null = "weight_reps"): HevyTemplate =>
  ({ id, title, type, is_custom: true, primary_muscle_group: "chest", secondary_muscle_groups: [], equipment: "barbell" }) as HevyTemplate;
const need = (t: HevyTemplate) => ({ template: t });

const BENCH = makeExercise({ id: exerciseId(1), name: "Bench Press" });
const ROW = makeExercise({ id: exerciseId(2), name: "Row Erg", modality: "calories" });
const DIP = makeExercise({ id: exerciseId(3), name: "Dip", modality: "bodyweight_reps" });
const PLANK = makeExercise({ id: exerciseId(4), name: "Plank", modality: "duration" });
const VISIBLE = [BENCH, ROW, DIP, PLANK];

describe("20.0 AC26, AC27 — pairing cards model and validity", () => {
  it("an exact match is pre-selected; a trailing parenthetical is a similar match; nothing is New with the 19.1 prefill", () => {
    const cards = initialPairingCards(
      [need(tpl("A", "bench press")), need(tpl("B", "Bench Press (Barbell)")), need(tpl("C", "Zercher Squat"))],
      VISIBLE,
    );
    expect(cards.map((c) => [c.selected, c.match?.kind ?? null, c.match?.exerciseId ?? null])).toEqual([
      ["match", "exact", BENCH.id],
      ["match", "similar", BENCH.id],
      ["new", null, null],
    ]);
    expect(cards[2]!.newValue).toMatchObject({ name: "Zercher Squat", modality: "weight_reps" });
  });

  it("Echo Bike (calories) as New is Calories with the rule ticked; unticked it needs the rule", () => {
    const [card] = initialPairingCards([need(tpl("E", "Echo Bike (calories)", "reps_only"))], []);
    expect(card).toMatchObject({ selected: "new", rule: "calories_as_reps", ruleSuggested: "calories_as_reps" });
    expect(card!.newValue.modality).toBe("calories");
    expect(problemFor(card!, [])).toBeNull();
    expect(problemFor(setRule(card!, null), [])).toEqual({ kind: "rule_needed", rule: "calories_as_reps" });
  });

  it("an existing Calories exercise without the rule needs it; an assisted template on Bodyweight reps needs its rule", () => {
    const [row] = initialPairingCards([need(tpl("E", "Row Erg", "reps_only"))], VISIBLE);
    expect(row!.selected).toBe("match");
    expect(problemFor(setRule(row!, null), VISIBLE)).toEqual({ kind: "rule_needed", rule: "calories_as_reps" });
    const [dip] = initialPairingCards([need(tpl("D", "Dip", "bodyweight_assisted_reps"))], VISIBLE);
    expect(problemFor(setRule(dip!, null), VISIBLE)).toEqual({ kind: "rule_needed", rule: "assist_weight_ignored" });
    expect(problemFor(setRule(dip!, "assist_weight_ignored"), VISIBLE)).toBeNull();
  });

  it("weight_reps picked to a Duration exercise is a type problem with both labels", () => {
    const [card] = initialPairingCards([need(tpl("A", "Bench Press"))], VISIBLE);
    expect(problemFor(chooseExisting(card!, PLANK), VISIBLE)).toEqual({ kind: "type", hevyLabel: "Weight & reps", modalityLabel: "Duration" });
  });

  it("New cards: a blank name, and the same name twice", () => {
    const [a, b] = initialPairingCards([need(tpl("A", "Row")), need(tpl("B", "row"))], []);
    expect(problemFor(setNewValue(a!, { ...a!.newValue, name: "  " }), [])).toEqual({ kind: "name", message: NEW_NAME_REQUIRED });
    const v = validity([a!, b!], []);
    expect(v.valid).toBe(false);
    expect([...v.problems.values()]).toEqual([{ kind: "same-new" }, { kind: "same-new" }]);
  });

  it("Skip needs nothing; a picked exercise that left the list is gone", () => {
    const [card] = initialPairingCards([need(tpl("A", "Bench Press"))], VISIBLE);
    expect(problemFor(chooseSkip(card!), [])).toBeNull();
    expect(problemFor(chooseExisting(card!, BENCH), [ROW])).toEqual({ kind: "gone" });
  });

  it("a template whose type SIN does not support starts as Skip and can only skip", () => {
    const [card] = initialPairingCards([need(tpl("X", "Odd Machine", null))], VISIBLE);
    expect(card!.selected).toBe("skip");
    expect(problemFor(chooseNew(card!), VISIBLE)).toEqual({ kind: "unsupported" });
  });

  it("decisionsOf gives one decision per card, in order", () => {
    const needs = [need(tpl("A", "Bench Press")), need(tpl("E", "Echo Bike (calories)", "reps_only")), need(tpl("S", "Stretching", "duration"))];
    const [a, e, s] = initialPairingCards(needs, VISIBLE);
    const decisions = decisionsOf([a!, e!, chooseSkip(s!)], needs);
    expect(decisions.map((d) => [d.template.id, d.action])).toEqual([["A", "pair"], ["E", "create"], ["S", "skip"]]);
    expect(decisions[0]).toMatchObject({ exerciseId: BENCH.id, rule: null });
    expect(decisions[1]).toMatchObject({ rule: "calories_as_reps", create: { name: "Echo Bike (calories)", modality: "calories" } });
  });
});

describe("20.0 AC27 — a New name that already exists (final review)", () => {
  it("is blocked with the existing exercise, so savePairings never makes a second one", () => {
    const [card] = initialPairingCards([need(tpl("Z", "Zercher Squat"))], VISIBLE);
    const renamed = setNewValue(chooseNew(card!), { ...card!.newValue, name: "bench  PRESS" });
    expect(problemFor(renamed, VISIBLE)).toEqual({ kind: "exists", exerciseName: "Bench Press" });
    expect(validity([renamed], VISIBLE).valid).toBe(false);
  });
});

describe("Minor 178 — a ticked rule that doesn't fit says to untick it", () => {
  it("Echo Bike (calories) matched to a Bodyweight reps exercise: rule_not_allowed ticked, fine unticked", () => {
    const [card] = initialPairingCards([need(tpl("E", "Echo Bike (calories)", "reps_only"))], VISIBLE);
    const picked = chooseExisting(card!, DIP);
    expect(picked.rule).toBe("calories_as_reps");
    expect(problemFor(picked, VISIBLE)).toEqual({ kind: "rule_not_allowed" });
    expect(problemFor(setRule(picked, null), VISIBLE)).toBeNull();
  });
});

describe("Minor 193 — validity scans the catalog once", () => {
  it("normalizes each visible row and each card name about once, not cards × rows", () => {
    const rows = Array.from({ length: 300 }, (_, i) => makeExercise({ id: exerciseId(1000 + i), name: `Row ${i}` }));
    const cards = initialPairingCards(
      Array.from({ length: 50 }, (_, i) => need(tpl(`T${i}`, `Brand New ${i}`))),
      [],
    ).map(chooseNew);
    core.normalizeCalls = 0;
    validity(cards, rows);
    expect(core.normalizeCalls).toBeLessThanOrEqual(2 * cards.length + rows.length);
  });
});

describe("minor 820 — a new card's own problem comes before the same-name clash", () => {
  it("minor 820: the same two cards: invalid, then same-new", () => {
    const [a, b] = initialPairingCards([need(tpl("A", "Row")), need(tpl("B", "row"))], []);
    const { problems } = validity([setNewValue(a!, { ...a!.newValue, modality: null }), b!], []);
    expect(problems.get("A")).toEqual({ kind: "invalid" });
    expect(problems.get("B")).toEqual({ kind: "same-new" });
  });
});
