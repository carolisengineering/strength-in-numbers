import {
  exportPairFor,
  HEVY_TYPE_VALUES,
  hevyPairingProblem,
  hevyTypeForModality,
  type HevyMapping,
  type HevyPairInput,
  type HevyTemplate,
  type HevyType,
  type MeasureRule,
  type Modality,
  type UnmappedExercise,
} from "@sin/core";

/**
 * Spec 20.2 AC13 / AC14, §6.5: the "Match exercises for Hevy" cards as a pure model — one card per unmapped exercise,
 * each picked, created in Hevy, or left out of this send. Pure.
 */

export interface CreateDraft {
  title: string;
  hevyType: HevyType;
  /** SIN catalog ids, translated only by `hevyExerciseCreateBody`. */
  primaryMuscle: string | null;
  otherMuscles: string[];
  equipment: string | null;
}

export type CardChoice =
  | null
  | { kind: "pick"; template: HevyTemplate }
  | { kind: "create"; draft: CreateDraft; created?: { id: string } }
  | { kind: "leave" };

export interface ExportCard {
  exercise: UnmappedExercise;
  choice: CardChoice;
}

/** D5: a Calories exercise goes to Hevy as reps (`calories_as_reps`); nothing else carries a rule. */
const ruleFor = (modality: Modality): MeasureRule | null => (modality === "calories" ? "calories_as_reps" : null);

/** A card for each unmapped exercise that still has no export pair (one may have appeared since the build). */
export function initialExportCards(unmapped: readonly UnmappedExercise[], mapping: HevyMapping, rootOf: (id: string) => string): ExportCard[] {
  return unmapped.filter((e) => exportPairFor(e.exerciseId, mapping, rootOf, e.modality) === null).map((exercise) => ({ exercise, choice: null }));
}

/** AC13: the Hevy templates this exercise's sets can go to (a template of unknown type never can). */
export function acceptableTemplates(templates: readonly HevyTemplate[], modality: Modality): HevyTemplate[] {
  return templates.filter((t) => t.type !== null && hevyPairingProblem(t.type, modality, ruleFor(modality)) === null);
}

/** AC14: the Hevy types a created exercise may take for this modality. */
export function allowedHevyTypes(modality: Modality): HevyType[] {
  return HEVY_TYPE_VALUES.filter((t) => hevyPairingProblem(t, modality, ruleFor(modality)) === null);
}

/** AC14: the create step's prefill — the SIN name (` (calories)` for Calories, D5), the matching type, the row's muscles and equipment. */
export function createDraftFor(
  exercise: UnmappedExercise,
  row: { primaryMuscleId: string | null; secondaryMuscleIds: readonly string[]; equipmentId: string | null } | undefined,
): CreateDraft {
  return {
    title: exercise.modality === "calories" ? `${exercise.name} (calories)` : exercise.name,
    hevyType: hevyTypeForModality(exercise.modality),
    primaryMuscle: row?.primaryMuscleId ?? null,
    otherMuscles: [...(row?.secondaryMuscleIds ?? [])],
    equipment: row?.equipmentId ?? null,
  };
}

/** AC13: Continue needs every card chosen, and every create made in Hevy. */
export function canContinue(cards: readonly ExportCard[]): boolean {
  return cards.every((c) => c.choice !== null && (c.choice.kind !== "create" || c.choice.created !== undefined));
}

/** AC13 / AC14: the pairs to save — an exercise's first pairing is its `exportAs` (19.0 AC24). */
export function upsertsFor(cards: readonly ExportCard[]): HevyPairInput[] {
  return cards.flatMap((c): HevyPairInput[] => {
    const base = { role: "exercise" as const, exerciseId: c.exercise.exerciseId, measureRule: ruleFor(c.exercise.modality), exportAs: true };
    if (c.choice?.kind === "pick") return [{ hevyTemplateId: c.choice.template.id, hevyTitle: c.choice.template.title, hevyType: c.choice.template.type, ...base }];
    if (c.choice?.kind === "create" && c.choice.created) {
      return [{ hevyTemplateId: c.choice.created.id, hevyTitle: c.choice.draft.title.trim(), hevyType: c.choice.draft.hevyType, ...base }];
    }
    return [];
  });
}

/** D2: the exercises left out of this send only (nothing is saved for them). */
export function leftOut(cards: readonly ExportCard[]): Set<string> {
  return new Set(cards.filter((c) => c.choice?.kind === "leave").map((c) => c.exercise.exerciseId));
}

/** What a card without a choice shows: the three choices, Pick's list, or Create's fields. */
export type MatchMode = "choose" | "pick" | "create";

/**
 * Refactor PR 14b: one card's view state on the sheet. Change, a pick and Back reset nothing here but `checkFailure`,
 * which a mode change clears (minor 1106), so a typed search and an edited draft survive them. `error` is kept whatever
 * the mode; the sheet draws it only while the card has no choice (#446, minor 1107).
 */
export interface MatchCardState {
  mode: MatchMode;
  search: string;
  /** Made on the first Create in Hevy, from `createDraftFor`, then edited in place. */
  draft?: CreateDraft;
  error: string;
  /**
   * Minor 259: the draft that was sent by a create that failed without a clear answer; the card offers Check Hevy
   * instead of Create, and the check looks for what was sent, whatever the fields say now.
   */
  unsure?: CreateDraft;
  /**
   * Minor 1106: a failed Check Hevy's sentence, drawn under Check Hevy while `error` stays the unsure reason. Cleared by
   * the next check and by any mode change.
   */
  checkFailure?: string;
}

/** By exercise id; a missing entry is `INITIAL_CARD`. */
export type MatchState = Readonly<Record<string, MatchCardState>>;

/** Minor 1002: read-only by type as well as frozen, so no caller can write to the shared object. */
export const INITIAL_CARD: Readonly<MatchCardState> = Object.freeze({ mode: "choose", search: "", error: "" });

export function cardOf(state: MatchState, id: string): Readonly<MatchCardState> {
  return state[id] ?? INITIAL_CARD;
}

export type MatchAction =
  | { type: "setMode"; id: string; mode: MatchMode }
  | { type: "setSearch"; id: string; search: string }
  /**
   * Opens Create in Hevy and clears the error, unless the card is unsure: its reason stays above Check Hevy (minor 1104,
   * owner call 6); `draft` is used only when the card has none (minor 1008: the caller builds it, so the reducer is pure).
   */
  | { type: "startCreate"; id: string; draft: CreateDraft }
  | { type: "editDraft"; id: string; draft: CreateDraft }
  | { type: "setError"; id: string; error: string }
  | { type: "setUnsure"; id: string; unsure: CreateDraft | undefined }
  /** Minor 1106: a failed Check Hevy's sentence, or `undefined` to clear it. */
  | { type: "setCheckFailure"; id: string; failure: string | undefined }
  /** Hevy's custom-exercise limit: the error, and the card is back on its three choices. */
  | { type: "createLimited"; id: string; error: string }
  /** Minor 259: a create that may have reached Hevy: the draft that was sent, and the error. */
  | { type: "createUnsure"; id: string; sent: CreateDraft; error: string };

function withCard(state: MatchState, id: string, change: Partial<MatchCardState>): MatchState {
  return { ...state, [id]: { ...cardOf(state, id), ...change } };
}

/** Refactor PR 14b: Match for Hevy's per-card state. Pure; a new object for each change. */
export function matchReducer(state: MatchState, action: MatchAction): MatchState {
  switch (action.type) {
    case "setMode":
      return withCard(state, action.id, { mode: action.mode, checkFailure: undefined });
    case "setSearch":
      return withCard(state, action.id, { search: action.search });
    case "startCreate": {
      const card = cardOf(state, action.id);
      return withCard(state, action.id, { mode: "create", error: card.unsure ? card.error : "", draft: card.draft ?? action.draft });
    }
    case "editDraft":
      return withCard(state, action.id, { draft: action.draft });
    case "setError":
      return withCard(state, action.id, { error: action.error });
    case "setUnsure":
      return withCard(state, action.id, { unsure: action.unsure });
    case "setCheckFailure":
      return withCard(state, action.id, { checkFailure: action.failure });
    case "createLimited":
      return withCard(state, action.id, { error: action.error, mode: "choose" });
    case "createUnsure":
      return withCard(state, action.id, { unsure: action.sent, error: action.error });
  }
}
