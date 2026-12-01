import { SUPERSET_GROUP_VALUE_MAX } from "../dto/routine.js";
import { ROUTINE_SECTIONS_MAX, SECTION_NAME_MAX } from "../dto/routine-section.js";
import type { Modality, UnitPreference } from "../enums.js";
import { formatClock } from "../timer.js";
import { cleanLine, cleanNotes } from "./importText.js";
import { sectionFromPlaceholder } from "./sections.js";
import type { HevyPair } from "./types.js";

/**
 * Spec 19.1: what the workout and routine translators share. Internal: the barrel re-exports only the two context
 * types and `assignSupersets`, through `importWorkout.ts`.
 */

/** What the import knows about one of the caller's SIN exercises. */
export interface ImportExerciseInfo {
  name: string;
  modality: Modality;
  active: boolean;
  /** The lineage root: `COALESCE(forked_from_exercise_id, id)`. */
  rootId: string;
}

/** Loaded once per request (§6.1): the mapping by Hevy template id, the exercises by SIN id, the unit, the clock. */
export interface HevyImportContext {
  pairs: ReadonlyMap<string, HevyPair>;
  exercises: ReadonlyMap<string, ImportExerciseInfo>;
  unit: UnitPreference;
  now: Date;
}

type PairLookup = Pick<HevyImportContext, "pairs" | "exercises">;

/** The SIN exercise an `exercise` pair points at, or `null` when the pair cannot be used (AC4). */
export function usableExercise(pair: HevyPair | undefined, ctx: PairLookup): ImportExerciseInfo | null {
  if (pair === undefined || pair.role !== "exercise") return null;
  if (pair.exerciseId === null || pair.hevyType === null) return null;
  const info = ctx.exercises.get(pair.exerciseId);
  return info !== undefined && info.active ? info : null;
}

/** AC4: the template ids with no usable pair, each once, in first-seen order. */
export function unpairedTemplateIds(templateIds: Iterable<string>, ctx: PairLookup): string[] {
  const out = new Set<string>();
  for (const id of templateIds) {
    const pair = ctx.pairs.get(id);
    if (pair !== undefined && pair.role !== "exercise") continue;
    if (usableExercise(pair, ctx) === null) out.add(id);
  }
  return [...out];
}

/**
 * AC3 / AC11: the section a placeholder starts, through 19.0's `sectionFromPlaceholder`. Control characters are
 * removed first (the note keeps TAB, LF, CR; the name keeps none), because SIN's section schemas refuse them.
 * Spec 09.5 AC30: a duration that rounds to a positive whole number of seconds adds a `Time m:ss` first note line.
 */
export function placeholderSection(
  role: "warmup_placeholder" | "workout_placeholder",
  rawNotes: string | null,
  durationSeconds: number | null,
): { name: string; notes: string | null; nameCut: boolean; notesCut: boolean } {
  // A lone CR splits a line like LF (minors 150, 211): `sectionFromPlaceholder` splits on CRLF, CR and LF.
  const notes = cleanNotes(rawNotes, Number.MAX_SAFE_INTEGER).value;
  // #237: each Hevy duration is finite, but their sum can overflow to Infinity; that adds no Time line.
  const seconds = durationSeconds === null || !Number.isFinite(durationSeconds) ? 0 : Math.round(durationSeconds);
  const section = sectionFromPlaceholder(role, notes, seconds > 0 ? `Time ${formatClock(seconds)}` : null);
  return {
    name: cleanLine(section.name, SECTION_NAME_MAX).value ?? "Workout",
    notes: section.note,
    nameCut: section.notices.includes("section_name_cut"),
    notesCut: section.notices.includes("section_note_cut"),
  };
}

/** The section notices, shared by the workout and routine code lists. */
type SectionNoticeCode = "section_empty" | "sections_over_limit" | "section_name_trimmed" | "section_notes_trimmed";

/**
 * Walks placeholders into sections (AC3): a placeholder opens a section that is created only when a stored exercise
 * lands in it (else `section_empty`); past `ROUTINE_SECTIONS_MAX` a placeholder is ignored (`sections_over_limit`)
 * and the exercises after it stay in the last section. The trimmed notices are added by `keep`, for the sections
 * that are stored (minor 148: the routine item cap can still remove a section).
 */
export class SectionWalk {
  readonly sections: { name: string; notes: string | null }[] = [];
  private readonly cuts: { nameCut: boolean; notesCut: boolean }[] = [];
  private open: ReturnType<typeof placeholderSection> | null = null;
  private current: number | null = null;

  constructor(private readonly notices: { add(code: SectionNoticeCode): void }) {}

  /** `durationSeconds`: the placeholder's summed duration (Spec 09.5 AC30); the routine walk passes `null`. */
  placeholder(role: "warmup_placeholder" | "workout_placeholder", rawNotes: string | null, durationSeconds: number | null): void {
    if (this.open !== null) this.notices.add("section_empty");
    if (this.sections.length >= ROUTINE_SECTIONS_MAX) {
      this.notices.add("sections_over_limit");
      this.open = null;
      return;
    }
    this.open = placeholderSection(role, rawNotes, durationSeconds);
  }

  /** The section index for a stored exercise, creating the open section if there is one. */
  place(): number | null {
    if (this.open !== null) {
      this.cuts.push({ nameCut: this.open.nameCut, notesCut: this.open.notesCut });
      this.sections.push({ name: this.open.name, notes: this.open.notes });
      this.current = this.sections.length - 1;
      this.open = null;
    }
    return this.current;
  }

  finish(): void {
    if (this.open !== null) this.notices.add("section_empty");
    this.open = null;
  }

  /** The trimmed notices of the sections that are stored, by index into `sections`. */
  keep(indexes: Iterable<number>): void {
    for (const index of indexes) {
      const cut = this.cuts[index]!;
      if (cut.nameCut) this.notices.add("section_name_trimmed");
      if (cut.notesCut) this.notices.add("section_notes_trimmed");
    }
  }
}

/**
 * AC7 / AC11: superset groups for stored items in order. Each distinct key with at least two members becomes 1, 2,
 * 3… in order of first appearance; a key with one member is `null`; a group past `SUPERSET_GROUP_VALUE_MAX` is
 * `null` (`overLimit`, per group); with `maxMembers`, members past it are `null` (`cut`, per group).
 */
export function assignSupersets<K>(
  ids: readonly (K | null)[],
  opts: { maxMembers?: number } = {},
): { groups: (number | null)[]; overLimit: number; cut: number } {
  const members = new Map<K, number>();
  for (const id of ids) if (id !== null) members.set(id, (members.get(id) ?? 0) + 1);
  const numbers = new Map<K, number | null>();
  let next = 1;
  let overLimit = 0;
  let cut = 0;
  for (const [id, n] of members) {
    if (n < 2) {
      numbers.set(id, null);
    } else if (next > SUPERSET_GROUP_VALUE_MAX) {
      numbers.set(id, null);
      overLimit += 1;
    } else {
      numbers.set(id, next);
      next += 1;
      if (opts.maxMembers !== undefined && n > opts.maxMembers) cut += 1;
    }
  }
  const seen = new Map<K, number>();
  const groups = ids.map((id) => {
    if (id === null) return null;
    const k = (seen.get(id) ?? 0) + 1;
    seen.set(id, k);
    return opts.maxMembers !== undefined && k > opts.maxMembers ? null : numbers.get(id)!;
  });
  return { groups, overLimit, cut };
}
