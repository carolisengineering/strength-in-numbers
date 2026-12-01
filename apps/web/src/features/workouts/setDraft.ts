import {
  SET_CALORIES_MAX,
  SET_DISTANCE_MAX,
  SET_DURATION_S_MAX,
  SET_REPS_MAX,
  SET_WEIGHT_MAX,
  toCanonicalMeters,
  type CreateSet,
  type DistanceUnit,
  type Modality,
  type PlannedSet,
  type SetEntry,
  type SetType,
  type WeightUnit,
} from "@sin/core";
import { formatWeight } from "../routines/targetFormat";
import { visibleMeasures } from "./measures";
import { nextPlanned } from "./plannedSets";

export type DraftField = "weight" | "reps" | "distance" | "minutes" | "seconds" | "rpe" | "calories";

/** What the lifter has typed but not yet logged. Strings, because "12." and "" are legitimate while typing. */
export interface SetDraft {
  weight: string;
  reps: string;
  distance: string;
  minutes: string;
  seconds: string;
  rpe: string;
  /** Whole calories (Spec 18.1). */
  calories: string;
  weightUnit: WeightUnit;
  distanceUnit: DistanceUnit;
  setType: SetType;
  /** Becomes the create's `clientGeneratedId`; minted per attempt, kept across retries (§6.5). */
  attemptKey: string;
}

export interface UnitDefaults {
  weightUnit: WeightUnit;
  distanceUnit: DistanceUnit;
}

export type SetBody = Omit<CreateSet, "clientGeneratedId" | "isComplete">;

export type ParseResult =
  | { ok: true; body: SetBody }
  | { ok: false; errors: Partial<Record<DraftField, string>> };

/**
 * D26: the weight unit follows the preference; the distance unit is derived from it. Spec 18.1 AC9: a carry
 * (`weight_distance`) starts in meters whatever the profile says — carries are tens of meters, not km or miles.
 */
export const unitDefaultsFor = (pref: "kg" | "lb", modality?: Modality): UnitDefaults => {
  const weightUnit: WeightUnit = pref;
  if (modality === "weight_distance") return { weightUnit, distanceUnit: "m" };
  return pref === "kg" ? { weightUnit, distanceUnit: "km" } : { weightUnit, distanceUnit: "mi" };
};

// Static messages: never echo what was typed.
const MSG = {
  required: "Required",
  number: "Enter a number",
  whole: "Enter a whole number",
  negative: "Can't be negative",
  decimals: "Use up to 3 decimal places",
  large: "Too large",
  seconds: "Seconds must be 0–59",
} as const;

type Parsed = { value: number } | { error: string };

function parseDecimal(raw: string, max: number): Parsed {
  const s = raw.trim().replace(",", ".");
  if (s === "") return { error: MSG.required };
  if (/^-\d+(\.\d+)?$/.test(s)) return { error: MSG.negative };
  if (!/^\d+(\.\d+)?$/.test(s)) return { error: MSG.number };
  if ((s.split(".")[1]?.length ?? 0) > 3) return { error: MSG.decimals };
  const value = Number(s);
  return value > max ? { error: MSG.large } : { value };
}

function parseWhole(raw: string, max: number): Parsed {
  const s = raw.trim();
  if (s === "") return { error: MSG.required };
  if (/^-\d+$/.test(s)) return { error: MSG.negative };
  if (/^\d+[.,]\d*$/.test(s)) return { error: MSG.whole };
  if (!/^\d+$/.test(s)) return { error: MSG.number };
  const value = Number(s);
  return value > max ? { error: MSG.large } : { value };
}

export function parseDraft(modality: Modality, d: SetDraft): ParseResult {
  const errors: Partial<Record<DraftField, string>> = {};
  const body: SetBody = { setType: d.setType };
  const visible = visibleMeasures(modality);

  if (visible.includes("weight")) {
    const p = parseDecimal(d.weight, SET_WEIGHT_MAX);
    if ("error" in p) errors.weight = p.error;
    else {
      body.weight = p.value;
      body.weightUnit = d.weightUnit;
    }
  }
  if (visible.includes("reps")) {
    const p = parseWhole(d.reps, SET_REPS_MAX);
    if ("error" in p) errors.reps = p.error;
    else body.reps = p.value;
  }
  if (visible.includes("distance")) {
    const p = parseDecimal(d.distance, SET_DISTANCE_MAX);
    if ("error" in p) errors.distance = p.error;
    else if (toCanonicalMeters(p.value, d.distanceUnit) > SET_DISTANCE_MAX) errors.distance = MSG.large;
    else {
      body.distance = p.value;
      body.distanceUnit = d.distanceUnit;
    }
  }
  if (visible.includes("durationS")) {
    const minutesEmpty = d.minutes.trim() === "";
    const secondsEmpty = d.seconds.trim() === "";
    if (minutesEmpty && secondsEmpty) {
      errors.minutes = MSG.required;
    } else {
      const m = minutesEmpty ? { value: 0 } : parseWhole(d.minutes, SET_DURATION_S_MAX);
      const s = secondsEmpty ? { value: 0 } : parseWhole(d.seconds, 59);
      if ("error" in m) errors.minutes = m.error;
      if ("error" in s) errors.seconds = s.error === MSG.large ? MSG.seconds : s.error;
      if (!("error" in m) && !("error" in s)) {
        const total = m.value * 60 + s.value;
        if (total > SET_DURATION_S_MAX) errors.minutes = MSG.large;
        else body.durationS = total;
      }
    }
  }
  if (visible.includes("calories")) {
    const p = parseWhole(d.calories, SET_CALORIES_MAX);
    if ("error" in p) errors.calories = p.error;
    else body.calories = p.value;
  }
  // Spec 17.1 Phase A: RPE has no input any more, so it is read but never an error the lifter could not see
  // or fix. A valid value (a stored set's own, or an old draft's) is sent as before; an unparsable one is dropped.
  if (d.rpe.trim() !== "") {
    const s = d.rpe.trim().replace(",", ".");
    const value = Number(s);
    if (/^\d+(\.\d)?$/.test(s) && value >= 1 && value <= 10) body.rpe = value;
  }

  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, body };
}

/** The API names measures; the form has inputs. A server unit error belongs under its value's input. */
const INPUT_FOR_MEASURE: Record<string, DraftField> = {
  weight: "weight",
  weightUnit: "weight",
  reps: "reps",
  distance: "distance",
  distanceUnit: "distance",
  durationS: "minutes",
  calories: "calories",
  // No `rpe`: it has no input (Spec 17.1 Phase A), so a server error on it is a form-level message.
};

/**
 * Which input a server field path (`weight`, `body.reps`, `/rpe`) belongs to, or `null` for a path
 * that matches none (shown as a form-level message instead).
 */
export function draftFieldForPath(path: string): DraftField | null {
  const last = path.split(/[./]/).at(-1) ?? "";
  return Object.hasOwn(INPUT_FOR_MEASURE, last) ? (INPUT_FOR_MEASURE[last] ?? null) : null;
}

/**
 * A 422's field errors sorted for a set form: each known path's first message on its input (`draftFieldForPath`), and
 * every other message, in order, for the form's own line. The three set forms share it; each keeps its own fallback.
 */
export function splitSetFieldErrors(fieldErrors: readonly { path: string; message: string }[]): {
  matched: Partial<Record<DraftField, string>>;
  unmatched: string[];
} {
  const matched: Partial<Record<DraftField, string>> = {};
  const unmatched: string[] = [];
  for (const { path, message } of fieldErrors) {
    const field = draftFieldForPath(path);
    if (field) matched[field] ??= message;
    else unmatched.push(message);
  }
  return { matched, unmatched };
}

/**
 * Only what changed, for `PATCH /v1/sets/{id}`; `null` when nothing did (the caller sends no request).
 * Never RPE: nothing on screen can change it (Spec 17.1 Phase A), so an edit must never send it — not even
 * `null` when a stored value fails to round-trip through the draft's text.
 */
export function diffForPatch(set: SetEntry, body: SetBody): Partial<SetBody> | null {
  const out: Partial<SetBody> = {};
  if (body.setType !== undefined && body.setType !== set.setType) out.setType = body.setType;
  if (body.weight !== undefined && body.weight !== set.weight) out.weight = body.weight;
  if (body.weightUnit !== undefined && body.weightUnit !== set.weightUnit) out.weightUnit = body.weightUnit;
  if (body.reps !== undefined && body.reps !== set.reps) out.reps = body.reps;
  if (body.distance !== undefined && body.distance !== set.distance) out.distance = body.distance;
  if (body.distanceUnit !== undefined && body.distanceUnit !== set.distanceUnit) out.distanceUnit = body.distanceUnit;
  if (body.durationS !== undefined && body.durationS !== set.durationS) out.durationS = body.durationS;
  if (body.calories !== undefined && body.calories !== set.calories) out.calories = body.calories;
  return Object.keys(out).length === 0 ? null : out;
}

const text = (n: number | null): string => (n === null ? "" : String(n));

/** The one place copy-forward and edit-sheet prefill happen. A null measure becomes "" (never "0"). A copied-forward
 * draft is a new set, so it is always working; an edit prefills through `draftForEdit`, which keeps the stored type. */
export function draftFromSet(set: SetEntry | null, defaults: UnitDefaults, attemptKey: string): SetDraft {
  if (set === null) {
    return {
      weight: "",
      reps: "",
      distance: "",
      minutes: "",
      seconds: "",
      rpe: "",
      calories: "",
      ...defaults,
      setType: "working",
      attemptKey,
    };
  }
  return {
    weight: text(set.weight),
    reps: text(set.reps),
    distance: text(set.distance),
    minutes: set.durationS === null ? "" : String(Math.floor(set.durationS / 60)),
    seconds: set.durationS === null ? "" : String(set.durationS % 60),
    rpe: text(set.rpe),
    calories: text(set.calories),
    weightUnit: set.weightUnit ?? defaults.weightUnit,
    distanceUnit: set.distanceUnit ?? defaults.distanceUnit,
    setType: "working",
    attemptKey,
  };
}

/** An edit sheet's draft of a stored set: its values and its own set type (#129: a warm-up stays a warm-up). */
export function draftForEdit(set: SetEntry, defaults: UnitDefaults): SetDraft {
  return { ...draftFromSet(set, defaults, "edit"), setType: set.setType };
}

/** Everything a set's draft or line can show: two sets with the same key read the same (Spec 17.4 AC7, Spec 17.5 AC8). */
export function setValuesKey(set: SetEntry): string {
  return [set.setType, set.weight, set.weightUnit, set.reps, set.distance, set.distanceUnit, set.durationS, set.calories].join("|");
}

/**
 * The one place a draft is built from a card's list (Spec 10.2 AC22): today's copy-forward of the last logged
 * set, then — only when a planned row is next — the row overlaid. A field the row leaves null keeps the
 * copy-forward value (D4). RPE is always blank: it is per set, and since Spec 17.1 Phase A nothing on screen
 * shows it, so a new set must never carry the previous set's value. Only the edit sheet (`draftFromSet`
 * directly) keeps a stored RPE, so an edit never clears it.
 *
 * Spec 17.4 D1, D2: the overlay leaves what the lifter just did in place where the plan holds still. The weight and
 * its unit stay when this row plans the same weight as the row just logged; the reps stay when they are inside this
 * row's range. Neither crosses a change of set type, so a warm-up or a drop set never sets up the next working set.
 */
export function seedDraft(args: {
  plannedSets: readonly PlannedSet[];
  sets: readonly SetEntry[];
  defaults: UnitDefaults;
  attemptKey: string;
}): SetDraft {
  const base = { ...draftFromSet(args.sets.at(-1) ?? null, args.defaults, args.attemptKey), rpe: "" };
  const next = nextPlanned(args.plannedSets, args.sets.length);
  if (next.kind !== "planned") return base;
  const { row } = next;
  const last = args.sets.at(-1);
  const lastRow = args.plannedSets[args.sets.length - 1];
  const carried = last !== undefined && lastRow !== undefined && last.setType === row.setType && lastRow.setType === row.setType ? { last, lastRow } : null;
  const keepWeight = carried !== null && carried.last.weight !== null && carried.lastRow.weight === row.weight && carried.lastRow.weightUnit === row.weightUnit;
  const keepReps = carried !== null && row.repsLow !== null && carried.last.reps !== null && carried.last.reps >= row.repsLow && carried.last.reps <= (row.repsHigh ?? row.repsLow);
  return {
    ...base,
    setType: row.setType,
    rpe: "",
    ...(row.repsLow !== null && !keepReps ? { reps: String(row.repsLow) } : {}),
    ...(row.weight !== null && row.weightUnit !== null && !keepWeight ? { weight: formatWeight(row.weight), weightUnit: row.weightUnit } : {}),
  };
}

export type DraftAction =
  | { type: "edit"; field: keyof Omit<SetDraft, "attemptKey">; value: string }
  | { type: "reset"; from: SetEntry | null; defaults: UnitDefaults }
  /** Spec 10.2 AC25: rebuild the draft for `sets` (an untouched draft following a count change). */
  | { type: "seed"; plannedSets: readonly PlannedSet[]; sets: readonly SetEntry[]; defaults: UnitDefaults }
  /** `plannedSets` / `sets` (the list BEFORE this set) let the next draft be the next planned row (AC24). */
  | { type: "logged"; set: SetEntry; plannedSets?: readonly PlannedSet[]; sets?: readonly SetEntry[] }
  /** A set was logged but the lifter has typed since the tap: keep their values, only re-mint the key. */
  | { type: "rekey" }
  /** Spec 17.5 AC11: an undone set's own values and set type, with a new key so a re-log is a new set. */
  | { type: "restore"; set: SetEntry; defaults: UnitDefaults };

/** `newKey` is injected so tests (and 06.2) control key minting. */
export function createDraftReducer(newKey: () => string) {
  return (state: SetDraft, action: DraftAction): SetDraft => {
    switch (action.type) {
      case "edit":
        return { ...state, [action.field]: action.value } as SetDraft;
      case "reset":
        return { ...draftFromSet(action.from, action.defaults, newKey()), rpe: "" }; // an entry-row draft: no hidden RPE
      case "rekey":
        return { ...state, attemptKey: newKey() };
      case "restore":
        return { ...draftForEdit(action.set, action.defaults), rpe: "", attemptKey: newKey() };
      case "seed":
        return seedDraft({ plannedSets: action.plannedSets, sets: action.sets, defaults: action.defaults, attemptKey: newKey() });
      case "logged": {
        const next = seedDraft({
          plannedSets: action.plannedSets ?? [],
          sets: [...(action.sets ?? []), action.set],
          defaults: { weightUnit: state.weightUnit, distanceUnit: state.distanceUnit },
          attemptKey: newKey(),
        });
        return next; // seedDraft already leaves RPE blank
      }
    }
  };
}
