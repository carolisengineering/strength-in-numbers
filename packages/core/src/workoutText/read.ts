/** Spec 10.4 §6.1, reading (AC5–AC13): `WorkoutTextReader`, one pass over the cleaned lines (refactor PR 13b). */
import { PLANNED_REPS_MAX, PLANNED_REPS_MIN } from "../dto/planned-set.js";
import type { SectionTimer } from "../dto/section-timer.js";
import { normalizeExerciseName } from "../exerciseMatch.js";
import { DIGIT, LETTER, bareHeading, strictHeadingOf, BARE_FOR_TIME, movementTextOf } from "./patterns.js";
import type { CleanResult } from "./clean.js";
import { ocrKey, addBadges, cleanWorkoutText } from "./clean.js";
import { TIME_CAP_LEAD, TIME_CAP_TAIL, AMRAP_LEAD, AMRAP_TAIL, timerLine, timerOfBadges } from "./timerLines.js";

/** #262: a Time Cap or AMRAP line (no score or range check), so the reader keeps it in the note inside a run. */
function isCapOrAmrapLine(line: string): boolean {
  const l = timerLine(line);
  return TIME_CAP_LEAD.test(l) || TIME_CAP_TAIL.test(l) || AMRAP_LEAD.test(l) || AMRAP_TAIL.test(l);
}

/** #279 (owner ruling 2026-11-05): a colon after Time Cap / AMRAP or at the end heads a new block. */
const CAP_OR_AMRAP_LABEL = /^(?:time\s*cap|amrap)\s*:|:$/i;
function isCapOrAmrapLabel(line: string): boolean {
  return CAP_OR_AMRAP_LABEL.test(timerLine(line));
}

/** Header names compare without case (the same header again, a card repeating its header). */
const headerKey = (line: string) => ocrKey(line).toLowerCase();

/** Name uncut; notes "\n"-joined, "" = none. */
export interface ReadSection {
  readonly name: string;
  readonly notes: string;
  readonly warmup: boolean;
  /** Spec 10.7 AC46–AC48: present only when the section is timed (`sectionTimerOf`). */
  readonly timer?: SectionTimer;
}
export interface ReadRow {
  readonly repsLow: number | null;
  readonly repsHigh: number | null;
}
export interface ReadItem {
  /** The exercise text as written. */
  readonly name: string;
  readonly nameKey: string;
  /** Index into `sections`; null = loose (preamble). */
  readonly section: number | null;
  /** null = rowless (a bare bulleted line). */
  readonly rows: readonly ReadRow[] | null;
  /** Rowless only: the line's rep range. */
  readonly quickReps: ReadRow | null;
  /** The reps as written: "21-15-9", "10", "10-15", "10/10"; set lines "6-6-4-4-10-10". */
  readonly repsText: string | null;
  readonly noteLines: readonly string[];
  /** Items sharing a run id are a superset candidate. */
  readonly run: number | null;
  /** Spec 05.3 AC34: read from a calorie form ("Max Cal …", "20 Cal …"). */
  readonly calories: boolean;
}
export interface ReadName {
  /** normalizeExerciseName(written), or `written:<name>` when that is empty (#169). */
  readonly key: string;
  readonly written: string;
  /** Names of the sections using it (loose omitted). */
  readonly sections: readonly string[];
  /** True iff every item with this key was read from a calorie form (minor 90, owner ruling O1): the hint for guessModality. */
  readonly calories: boolean;
}
export type LinePlacement = "heading" | "set-line" | "scheme" | "lead-in" | "separator" | "movement" | "note";
export interface ReadResult {
  /** Routine name, uncut. */
  readonly name: string | null;
  /** Routine note (preamble), "" = none. */
  readonly notes: string;
  readonly sections: readonly ReadSection[];
  readonly items: readonly ReadItem[];
  /** Distinct by key, first appearance. */
  readonly names: readonly ReadName[];
  readonly chunks: number;
  readonly lines: {
    readonly input: number;
    readonly furniture: number;
    readonly overlap: number;
    readonly placed: readonly { readonly text: string; readonly as: LinePlacement }[];
  };
}
const WARMUP = /^warm[\s-]?up$/i;
const TITLE_PUNCTUATION = /[:.!?,;]/;
const UPPER_START = /^\p{Lu}/u;
const LEADING_BULLET_MARK = /^[-•*]/;

interface MutableSection {
  name: string;
  notes: string[];
  warmup: boolean;
  strength: MutableItem | null;
  /** AC47: no line has been placed under the header yet. */
  fresh: boolean;
  /** AC52: a variant label was seen; the rest of the section is note. */
  notesOnly: boolean;
  /** Spec 10.7 AC44: every badge the header's copies showed, first seen first, no repeats; #267 picks among them. */
  badges: string[];
}
interface MutableItem {
  name: string;
  nameKey: string;
  section: number | null;
  rows: ReadRow[] | null;
  quickReps: ReadRow | null;
  repsText: string | null;
  noteLines: string[];
  run: number | null;
  calories: boolean;
}
/** `strict`: an AC48 run ("N Sets, 1 Set Every M:SS"), where a movement needs reps, a distance or a Max form. */
/** `list`: AC62, counted lines with no lead-in; its items are rowless. */
/**
 * `sets`: the lead-in is a plain sets line ("4 Sets", "3-4 Sets"), not a rounds or timer line: a label closes it (AC69,
 * minor 562). A sets line scored "for time" and AC48's "N Sets, 1 Set Every M:SS" are timer lines and keep it unset.
 */
type Run =
  | { id: number; kind: "scheme"; reps: number[]; text: string }
  | { id: number; kind: "lead-in"; n: number; strict?: boolean; line?: string; noteAt?: number; sets?: true }
  | { id: number; kind: "list" };

/** AC5 (c): a short title-cased line with no digit or sentence punctuation. */
function isGenericTitle(line: string): boolean {
  if (line.length > 40 || !LETTER.test(line) || DIGIT.test(line) || TITLE_PUNCTUATION.test(line) || LEADING_BULLET_MARK.test(line)) return false;
  const words = line.split(" ");
  if (words.length > 5) return false;
  if (line === line.toUpperCase()) return true;
  const firstLetter = line.match(LETTER)![0];
  if (!UPPER_START.test(firstLetter)) return false;
  return words.every((w) => (w.match(/\p{L}/gu)?.length ?? 0) < 4 || UPPER_START.test(w));
}

/**
 * The section a heading line starts, or null. `listOpen` turns off generic titles (AC5). `forced` (AC45: a line above
 * a header badge) always heads a section, named by the line less a trailing colon.
 */
function headingOf(line: string, last: boolean, listOpen: boolean, opts: { forced?: true } = {}): { name: string; workout: boolean } | null {
  const strict = strictHeadingOf(line);
  if (strict) return strict;
  if (!last && !listOpen && isGenericTitle(line)) return { name: line, workout: false };
  return opts.forced ? { name: bareHeading(line), workout: false } : null;
}

const SET_LINE = /^set\s+(\d{1,3})\s*:\s*(\d{1,4})\s+reps?(?:\s*@\s*(.+))?$/i;
const SCHEME = /^\d{1,4}(?:\s*[-–]\s*\d{1,4})+$/;
const LEAD_IN_SETS = /^(\d{1,2})\s+sets?:?$/i;
const LEAD_IN_ROUNDS = /^(?:then,?\s+)?(\d{1,2})\s+rounds?:?$/i;
const SEPARATOR = /^(?:directly into|into|then):$/i;
const BULLET = /^[-•*]\s*/;
const MOVEMENT_PUNCTUATION = /[:.!?;]/;
const RANGE_FORM = /^(\d{1,3})\s*[-–]\s*(\d{1,3})\s+(.+)$/;
const SPLIT_FORM = /^(\d{1,3})\/(\d{1,3})\s+(.+)$/;
const REPS_FORM = /^(\d{1,3})\s+(.+)$/;
// Item 111: one number shape and one list per kind of unit build UNIT_WORD, LEADING_MEASURE and LEADING_DISTANCE.
/** A measure's number, AC62: a decimal and a split value (`250/200m`) are one measure. */
const MEASURE_NUMBER = String.raw`\d{1,6}(?:[.,]\d{1,3})?(?:\/\d{1,6}(?:[.,]\d{1,3})?)?`;
/** AC11's distance units (`ft` since Spec 05.3). */
const DISTANCE_UNITS = "m|meters?|km|mi|miles?|ft";
const TIME_UNITS = "min|minutes?|sec|seconds?|s";
const CALORIE_UNITS = "cals?|calories?";
const ANY_UNIT = `${DISTANCE_UNITS}|${TIME_UNITS}|${CALORIE_UNITS}`;
const UNIT_WORD = new RegExp(`^(?:${ANY_UNIT})$`, "i");
/** AC48: "3 Sets, 1 Set Every 4:00" — a set count with more after a comma. */
const LEAD_IN_SETS_EVERY = /^(\d{1,2})\s+sets?\s*,\s*\S.*$/i;
/** AC61: "3-4 Sets" — a set-count range. */
const LEAD_IN_RANGE = /^(\d{1,2})\s*[-–]\s*(\d{1,2})\s+(sets?|rounds?):?$/i;
/** AC49: interval lines that describe the work, not a movement. */
const WORK_REST = /^(?:\d{1,3}x\s+)?\d{1,3}(?::\d{2})?s?\s+on\s*\/\s*\d{1,3}(?::\d{2})?s?\s+rest$/i;
const REST_LINE = /^rest\b/i;
/**
 * #155: the rest-pause technique names a movement ("Rest-Pause Curls", an en dash too); "Rest pause as needed",
 * "Rest-Pause between sets" or "Rest pause 30s" is still a Rest line. Tested only on short lines (isMovementText's 60).
 */
const REST_PAUSE_MOVEMENT =
  /^rest[\s\-–]*pause\s+(?!.*\b(?:as|between|for|after|until|each|per|on|of|then|and|with|to|needed|secs?|seconds?)\b)\D+$/i;
const isRestLine = (text: string): boolean => REST_LINE.test(text) && !(text.length <= 60 && REST_PAUSE_MOVEMENT.test(text));
/** A counted line that is structure, not a movement, once its comma goes ("5 Rounds of,", "8 Rest,"): #155 review. */
const STRUCTURE_START = /^(?:rounds?|sets?|supersets?|times?|rest|break)\b/i;
const DANGLING_END = /\s(?:of|through|for|then|and|with|to)$/i;
/**
 * Item 69: "Rx", "Rx:", "Rx (95/65 lb)", "Rx'd: 95/65" name the prescribed version, so the movements after it are the
 * workout. A name that only starts with Rx ("Rx Bar Hang": no colon, parenthesis or digit) is a movement.
 */
const RX_LINE = /^\(?rx(?:'?d)?\b(?=.*[:(\d]|\s*\)?$)/i;
/**
 * AC50: "Max Cal Echo Bike with remaining time" — name the movement, keep the rest as its note. Linear only on
 * collapsed lines (single spaces): the lazy name before an optional suffix is quadratic over a long whitespace run.
 */
const MAX_LINE = /^(max(?:\s+(?:cal|calories|reps))?)\s+(\S.*?)(?:\s+(with\s+(?:the\s+)?remaining\s+time))?$/i;
/** AC51: "10 Tuckups + 15 Hollow Rocks". */
const PLUS = /\s\+\s/;
const TRAILING_PLUS = /\s?\+$/;
/** "Max Cal", "with remaining time" → "Max Cal, with remaining time". */
const maxNote = (max: RegExpExecArray) => [max[1]!, max[3]].filter((x): x is string => x !== undefined).join(", ");
/** AC11, AC50; AC62: a split value (`250/200m`) is one measure. */
const LEADING_MEASURE = new RegExp(String.raw`^(${MEASURE_NUMBER}\s?(?:${ANY_UNIT}))(?:\s|$)`, "i");
/** AC62: only a distance starts a counted line with no lead-in; a time never does ("20 Minute Cap"). */
const LEADING_DISTANCE = new RegExp(String.raw`^(${MEASURE_NUMBER}\s?(?:${DISTANCE_UNITS}))(?:\s|$)`, "i");
/** AC60: a load after " @ " ("5 Back Squats @ 60-65% of IRM") is the exercise's note, not its name. */
const LOAD_MARK = " @ ";
function splitLoad(text: string): { text: string; load: string | null } {
  const at = text.indexOf(LOAD_MARK);
  return at < 0 ? { text, load: null } : { text: text.slice(0, at).trim(), load: text.slice(at + 1).trim() };
}
/** Minors 108, 215: "1 Mile Run for time" names the run; "for time" is how it is scored, so it goes to the note. */
const FOR_TIME = /(?:,\s*|\s+)(for time)$/i;
/** Minor 283: a scheme or lead-in may also end in a colon ("21-15-9 For Time:", "3 Rounds For Time:"). */
const FOR_TIME_HEAD = /(?:,\s*|\s+)(for time):?$/i;
/** A trailing "for time" (after a space or a comma, with or without a space) off `text`. */
function takeForTime(text: string, pattern: RegExp = FOR_TIME): { text: string; forTime: string | null } {
  const m = pattern.exec(text);
  return m ? { text: text.slice(0, m.index), forTime: m[1]! } : { text, forTime: null };
}
/**
 * A movement line's name part, load and trailing `for time`: the load comes off first, then a trailing comma (which
 * belongs to the line, not the load) is read on the name part by #155's rule, then a trailing "for time" comes off the
 * name part (minor 215: every movement line; on an "A + B" line it describes the whole line, minor 216).
 */
function splitMovement(raw: string): { text: string; load: string | null; forTime: string | null } {
  const { text: named, load: rawLoad } = splitLoad(raw);
  const commaOnLoad = rawLoad !== null && rawLoad.endsWith(",");
  const text = dropMovementComma(commaOnLoad ? `${named},` : named);
  const load = commaOnLoad ? rawLoad.slice(0, -1).trimEnd() : rawLoad;
  return { ...takeForTime(text), load };
}
/**
 * Spec 05.3 AC36: "20 Cal Row", "15 Cals Ski Erg", "20cal Row" — a calorie goal on a movement. The name is the movement
 * alone and the measure its note; the number is never a target (FI-11). "Calf" never matches: a space must follow.
 * Minor 91 (owner ruling O2): a men's / women's pair ("20/15 Cal Row") is one calorie form too.
 */
const LEADING_CAL = /^(\d{1,4}(?:\/\d{1,4})?\s?(?:cals?|calories?))\s+(\S.*)$/i;
/** The leading calorie form, when what follows is one movement (never an "A + B" pair, AC37). */
function leadingCalorieOf(text: string): { measure: string; movement: string } | null {
  const m = LEADING_CAL.exec(text);
  if (!m || PLUS.test(m[2]!) || !isMovementText(m[2]!)) return null;
  return { measure: m[1]!, movement: m[2]! };
}
const MAX_CAL = /cal/i;

/** A leading rep form (AC9): reps for every set, the text as written, and a note for `a/b`. */
interface RepForm {
  readonly reps: ReadRow;
  readonly text: string;
  readonly name: string;
  readonly note: string | null;
}

function repFormOf(text: string): RepForm | null {
  const named = (rest: string) => LETTER.test(rest) && !UNIT_WORD.test(rest.split(" ")[0]!);
  const range = RANGE_FORM.exec(text);
  if (range) {
    const [lo, hi, rest] = [Number(range[1]), Number(range[2]), range[3]!];
    return lo >= PLANNED_REPS_MIN && lo <= hi && hi <= PLANNED_REPS_MAX && named(rest) ? { reps: { repsLow: lo, repsHigh: hi }, text: `${lo}-${hi}`, name: rest, note: null } : null;
  }
  const split = SPLIT_FORM.exec(text);
  if (split) {
    const [a, b, rest] = [Number(split[1]), Number(split[2]), split[3]!];
    const t = `${a}/${b}`;
    return a >= PLANNED_REPS_MIN && b >= PLANNED_REPS_MIN && a + b <= PLANNED_REPS_MAX && named(rest) ? { reps: { repsLow: a + b, repsHigh: a + b }, text: t, name: rest, note: t } : null;
  }
  const one = REPS_FORM.exec(text);
  if (one) {
    const [r, rest] = [Number(one[1]), one[2]!];
    return r >= PLANNED_REPS_MIN && r <= PLANNED_REPS_MAX && named(rest) ? { reps: { repsLow: r, repsHigh: r }, text: String(r), name: rest, note: null } : null;
  }
  return null;
}

function leadInCount(line: string): number | null {
  const m = LEAD_IN_SETS.exec(line) ?? LEAD_IN_ROUNDS.exec(line);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= 99 ? n : null;
}

/** AC8: ≤ 6 words, ≤ 60 characters, a letter, no colon or sentence punctuation, not a lead-in or scheme. */
/**
 * #155: a counted movement keeps its place when its line ends in a comma ("10 Push-ups," is Push-ups), under a run or
 * on a bullet. Anything else keeps the comma, so it stays a note (AC49): a cue, or structure such as "5 Rounds of,".
 */
function dropMovementComma(text: string): string {
  if (!text.endsWith(",")) return text;
  const bare = text.slice(0, -1).trimEnd();
  // Spec 05.3: a leading calorie line ("20 Cal Row,") is a counted movement too.
  if (leadingCalorieOf(bare) !== null) return bare;
  const form = repFormOf(bare);
  return form && isMovementText(bare) && !STRUCTURE_START.test(form.name) && !DANGLING_END.test(form.name) ? bare : text;
}

function isMovementText(text: string): boolean {
  return (
    text.length <= 60 && text.split(" ").length <= 6 && LETTER.test(text) && !MOVEMENT_PUNCTUATION.test(text) &&
    leadInCount(text) === null && !SCHEME.test(text)
  );
}

/**
 * Refactor PR 13b: a line that describes the interval or cues it, never a movement: a trailing comma, a work/rest
 * line, a rest line, an Rx line, or a parenthesized cue (AC49). Under a run it is the run's note; as a counted line it
 * isn't counted. Each caller passes the text it has.
 */
function isNotMovement(text: string): boolean {
  return text.endsWith(",") || WORK_REST.test(text) || isRestLine(text) || RX_LINE.test(text) || PARENTHESIZED.test(text);
}

/**
 * #169: a name with no letter or digit ("!!!", a section title used by its set lines) normalizes to "", which would
 * make every such name one Check card. It gets its own key per written form instead; a real key is only letters and
 * digits, so the ":" keeps the two kinds apart.
 */
function nameKeyOf(name: string): string {
  const key = normalizeExerciseName(name);
  return key === "" ? `written:${name}` : key;
}

/** Words that qualify a count rather than name a movement ("1 More Round", "5 Each Side", "100 Meters Easy"). */
const QUALIFIER_WORDS = new Set([
  "each", "side", "sides", "per", "total", "more", "easy", "attempt", "attempts", "then", "rest", "round", "rounds",
  "set", "sets", "time", "times", "of", "for", "and", "with", "to", "through", "break",
]);
/** A counted name that is structure, not a movement ("Rounds for time", "Reps of", "Each Side"). */
const isStructureName = (name: string) =>
  STRUCTURE_START.test(name) || DANGLING_END.test(name) || name.toLowerCase().split(" ").every((w) => QUALIFIER_WORDS.has(w));

type CountedItem = Omit<MutableItem, "nameKey" | "section" | "run">;

/**
 * Minor 110: the one reader of a rowless item, for a bare bullet (step 8) and an AC62 counted line. In order: a Max
 * form, then a leading calorie form, then a rep form, then (counted only) a leading distance.
 * - `max`: which Max forms count. A bullet takes any (AC50); a counted line only `Max Cal` (minor 109, owner ruling O3),
 *   so "Max effort today" stays a note.
 * - `counted`: AC62's extra rules. The whole line must pass AC8's movement test, a structure name ("5 Rounds") is not
 *   a movement, and a leading distance counts.
 * A trailing "for time" is already off: `splitMovement` takes it (minors 108, 215).
 */
function rowlessItemOf(text: string, opts: { max: "any" | "calories"; counted: boolean }): CountedItem | null {
  return maxItemOf(text, opts.max) ?? (opts.counted && !isMovementText(text) ? null : countedFormOf(text, opts.counted));
}

function maxItemOf(text: string, which: "any" | "calories"): CountedItem | null {
  const max = MAX_LINE.exec(text);
  if (!max || !isMovementText(max[2]!) || (which === "calories" && !MAX_CAL.test(max[1]!))) return null;
  return { name: max[2]!, rows: null, quickReps: null, repsText: null, noteLines: [maxNote(max)], calories: MAX_CAL.test(max[1]!) };
}

/** A leading calorie form, then a rep form, then (counted only) a leading distance. */
function countedFormOf(text: string, counted: boolean): CountedItem | null {
  const cal = leadingCalorieOf(text);
  if (cal) return { name: cal.movement, rows: null, quickReps: null, repsText: null, noteLines: [cal.measure], calories: true };
  const form = repFormOf(text);
  if (form) {
    return counted && isStructureName(form.name)
      ? null
      : { name: form.name, rows: null, quickReps: form.reps, repsText: form.text, noteLines: form.note ? [form.note] : [], calories: false };
  }
  if (!counted) return null;
  const distance = LEADING_DISTANCE.exec(text);
  if (!distance) return null;
  const rest = text.slice(distance[0].length).trim();
  return LETTER.test(rest) && !isStructureName(rest) ? { name: text, rows: null, quickReps: null, repsText: null, noteLines: [distance[1]!], calories: false } : null;
}

/** AC52: the first words that name an alternative version of the workout (lowercase). */
const VARIANT_WORDS = new Set([
  "scaled", "scale", "outdoor", "outdoors", "indoor", "modified", "beginner", "intermediate", "advanced",
  "alternative", "alternatives", "option", "options", "sub", "subs", "substitute", "intent", "travel", "home",
]);
const NON_LABEL = /^non[- ]/i;
const AT_HOME = /^at home\b/i;
const PARENTHESIZED = /^\(.*\)$/;
const FIRST_WORD = /^[\p{L}]+/u;

/** AC52: a line that starts an alternative (scaled, at home, "(No Bike)"); format lines like "For Time:" are not. */
function isVariantLabel(line: string): boolean {
  if (NON_LABEL.test(line) || AT_HOME.test(line)) return true;
  // "(No Bike)", "(Without a rower)", "(Scaled)" — but not a cue like "(each leg)".
  if (PARENTHESIZED.test(line)) {
    const inner = FIRST_WORD.exec(line.slice(1))?.[0].toLowerCase();
    return inner !== undefined && (inner === "no" || inner === "non" || inner === "without" || VARIANT_WORDS.has(inner));
  }
  // A variant word heads a label only when the line reads as one: "Scaled Run:", "Options", "INTENT" — not "Advanced Plank".
  const word = FIRST_WORD.exec(line)?.[0].toLowerCase();
  return word !== undefined && VARIANT_WORDS.has(word) && (line.endsWith(":") || !line.includes(" "));
}

/**
 * Refactor PR 13b: one read of one cleaned text. Its state is private, so only its own steps change it;
 * `readWorkoutText` makes a new one per call.
 * Read once: a second `read()` would append every section, item and placement again (minor 989).
 */
class WorkoutTextReader {
  readonly #clean: CleanResult;
  // The read so far: the sections and items, the routine's own notes, the open section and run.
  readonly #sections: MutableSection[] = [];
  readonly #items: MutableItem[] = [];
  readonly #routineNotes: string[] = [];
  #section: number | null = null;
  #run: Run | null = null;
  #runs = 0;
  /** AC68: a lead-in line a scheme just replaced before any movement, and where in the notes it belongs. */
  #replacedLeadIn: { line: string; at: number | undefined } | null = null;
  // Every input line's placement, the routine's name and whether a `Workout:` line gave it.
  readonly #placed: { text: string; as: LinePlacement }[] = [];
  #name: string | null = null;
  #nameFromWorkout = false;
  /** AC45: when the paste has header badges, only the lines above them head sections. */
  readonly #badgeMode: boolean;

  constructor(clean: CleanResult) {
    this.#clean = clean;
    this.#badgeMode = clean.tagged.some(Boolean);
  }

  /** The open run closes (a heading, a variant label, a separator, a set line, a bullet, or a line left to the note). */
  #closeRun(): void {
    this.#run = null;
  }

  /** Where the current line's note goes: the open section's notes, or the routine's before any section. */
  #notes(): string[] {
    return this.#section === null ? this.#routineNotes : this.#sections[this.#section]!.notes;
  }

  read(): ReadResult {
    this.#clean.lines.forEach((line, i) => {
      if (this.#heading(line, i)) return;
      const current = this.#section === null ? null : this.#sections[this.#section]!;
      // AC47: the card repeats its header as its first line ("Warmup" under Warmup).
      if (current?.fresh && headerKey(line) === headerKey(current.name)) {
        current.fresh = false;
        this.#placed.push({ text: line, as: "heading" });
        return;
      }
      if (current) current.fresh = false;
      // AC6: a Warmup is note-only; AC52: so is the rest of a section after a variant label.
      if (current && (current.warmup || current.notesOnly || isVariantLabel(line))) {
        if (!current.warmup) {
          current.notesOnly = true;
          this.#closeRun();
        }
        current.notes.push(line);
        this.#placed.push({ text: line, as: "note" });
        return;
      }
      // Minor 990: kept before `#construct`, so the line's note goes to the section open when the line arrived (only
      // `#heading` opens one; minor 1313).
      const notes = this.#notes();
      const as = this.#construct(line);
      // AC68: a lead-in remembers where in the notes it would sit, so a note line kept between it and the scheme
      // ("for time", "Rx") stays after it (line order).
      // Order 1: noteAt is set here, after #construct has opened the lead-in run, never inside it.
      if (as === "lead-in" && this.#run?.kind === "lead-in") this.#run.noteAt = notes.length;
      // Order 2: the replaced lead-in is spliced in before this line's own note is pushed below.
      // Order 3: #construct may have returned null with a replaced lead-in set (a sets run closed by a cap label); the
      // splice still runs, then the line closes the run and goes to the note.
      if (this.#replacedLeadIn !== null) {
        // AC68: the replaced lead-in goes to the note in line order, and is placed as a note.
        const { line: leadIn, at } = this.#replacedLeadIn;
        this.#replacedLeadIn = null;
        notes.splice(at ?? notes.length, 0, leadIn);
        for (let i = this.#placed.length - 1; i >= 0; i -= 1) {
          if (this.#placed[i]!.as === "lead-in" && this.#placed[i]!.text === leadIn) {
            this.#placed[i] = { text: leadIn, as: "note" };
            break;
          }
        }
      }
      if (as === "note") notes.push(line);
      if (as) {
        this.#placed.push({ text: line, as });
        return;
      }
      this.#closeRun();
      notes.push(line);
      this.#placed.push({ text: line, as: "note" });
    });

    const names: { key: string; written: string; sections: string[]; calories: boolean }[] = [];
    for (const item of this.#items) {
      let entry = names.find((n) => n.key === item.nameKey);
      if (!entry) names.push((entry = { key: item.nameKey, written: item.name, sections: [], calories: item.calories }));
      // Minor 90 (owner ruling O1): the hint holds only while every item with the key came from a calorie form.
      else if (!item.calories) entry.calories = false;
      const sectionName = item.section === null ? null : this.#sections[item.section]!.name;
      if (sectionName !== null && !entry.sections.includes(sectionName)) entry.sections.push(sectionName);
    }

    return {
      name: this.#name,
      notes: this.#routineNotes.join("\n"),
      sections: this.#sections.map(({ name: n, notes, warmup, badges }) => {
        // Spec 10.7 AC46–AC48: one post-pass per section; the timing lines stay in the note (D10).
        const timer = timerOfBadges(badges, notes);
        return { name: n, notes: notes.join("\n"), warmup, ...(timer ? { timer } : {}) };
      }),
      items: this.#items.map((it) => ({ ...it })),
      names,
      chunks: this.#clean.chunks,
      lines: { input: this.#clean.input, furniture: this.#clean.furniture, overlap: this.#clean.overlap, placed: [...this.#placed] },
    };
  }

  /** The heading branches of the loop: a heading line opens a section (or continues the open one), and is placed. */
  #heading(line: string, i: number): boolean {
    const heading = this.#badgeMode
      ? this.#clean.tagged[i]
        ? headingOf(line, false, false, { forced: true })
        : strictHeadingOf(line)
      : // An AC62 list does not hold off a generic title: a bulleted list of the same lines would not.
        headingOf(line, i === this.#clean.lines.length - 1, this.#run !== null && this.#run.kind !== "list");
    const open = this.#section === null ? null : this.#sections[this.#section]!;
    // AC46: the same header again (the next screenshot, overlap not removed) continues its section.
    if (heading && open && headerKey(heading.name) === headerKey(open.name)) {
      this.#closeRun();
      // Review Focus 2: the badge may show only on the repeated header.
      addBadges(open.badges, this.#clean.badges[i] ?? []);
      this.#placed.push({ text: line, as: "heading" });
      return true;
    }
    if (heading) {
      this.#closeRun();
      const warmup = WARMUP.test(heading.name);
      this.#sections.push({ name: heading.name, notes: [], warmup, strength: null, fresh: true, notesOnly: false, badges: [...(this.#clean.badges[i] ?? [])] });
      this.#section = this.#sections.length - 1;
      if (heading.workout && !this.#nameFromWorkout) {
        this.#name = heading.name;
        this.#nameFromWorkout = true;
      } else if (this.#name === null && !warmup) this.#name = heading.name;
      this.#placed.push({ text: line, as: "heading" });
      return true;
    }
    return false;
  }

  /** Steps 3–8: place the line as a construct ("note" keeps it in the note with the run open), or null to leave it to the note. */
  #construct(line: string): LinePlacement | null {
    const section = this.#section === null ? null : this.#sections[this.#section]!;

    // 3. Set lines: one strength item per section, named by the section's title (AC7).
    const set = section ? SET_LINE.exec(line) : null;
    if (set && section) {
      this.#closeRun();
      const reps = Number(set[2]);
      if (!section.strength) {
        this.#pushItem({ name: section.name, rows: [], quickReps: null, repsText: null, noteLines: [], run: null, calories: false });
        section.strength = this.#items[this.#items.length - 1]!;
      }
      const item = section.strength;
      item.rows!.push({ repsLow: reps, repsHigh: reps });
      item.repsText = item.rows!.map((r) => r.repsLow).join("-");
      if (set[3] !== undefined) item.noteLines.push(`Set ${Number(set[1])} @ ${set[3]}`);
      return "set-line";
    }

    // Minor 283 (owner ruling 2026-10-31): a scheme or lead-in may end in "for time" ("21-15-9 for time", "3 Rounds for
    // time"). It opens its run as it would without it, and the line stays in the note, so how it is scored is kept.
    const timed = takeForTime(line, FOR_TIME_HEAD);
    const head = timed.text;
    const scored = timed.forTime !== null;

    // 4. A scheme opens a run (AC8).
    if (SCHEME.test(head)) {
      // AC68 (minor 284, owner ruling 2026-11-01): a scheme that replaces a lead-in with no movement yet keeps its line
      // in the note ("3 Rounds" / "21-15-9" is those three rounds); the sets are the scheme's, never repeated.
      const open = this.#run;
      if (open?.kind === "lead-in" && open.line !== undefined && !this.#items.some((it) => it.run === open.id)) {
        this.#replacedLeadIn = { line: open.line, at: open.noteAt };
      }
      const reps = head.split(/\s*[-–]\s*/).map(Number);
      this.#run = { id: ++this.#runs, kind: "scheme", reps, text: reps.join("-") };
      return scored ? "note" : "scheme";
    }

    // 5. A lead-in opens a run of N sets (AC9); "N Sets, 1 Set Every M:SS" also stays in the note (AC48).
    // AC48 reads the line as written: "3 Sets, for time" is "N Sets, …" and keeps coaching text out of the exercises.
    const every = LEAD_IN_SETS_EVERY.exec(line);
    if (every && Number(every[1]) >= 1) {
      this.#run = { id: ++this.#runs, kind: "lead-in", n: Number(every[1]), strict: true };
      return "note";
    }
    // AC61: "3-4 Sets" opens a run of the low end and stays in the note, so the range is not lost.
    const range = LEAD_IN_RANGE.exec(head);
    if (range && Number(range[1]) >= 1 && Number(range[1]) <= Number(range[2])) {
      this.#run = { id: ++this.#runs, kind: "lead-in", n: Number(range[1]), ...(!scored && /^sets?$/i.test(range[3]!) ? { sets: true as const } : {}) };
      return "note";
    }
    const n = leadInCount(head);
    if (n !== null) {
      // `line` only when it is placed as a lead-in: a scored one is already in the note (AC68 must not add it twice).
      const sets = !scored && LEAD_IN_SETS.test(head) ? { sets: true as const } : {};
      this.#run = scored ? { id: ++this.#runs, kind: "lead-in", n, ...sets } : { id: ++this.#runs, kind: "lead-in", n, line, ...sets };
      return scored ? "note" : "lead-in";
    }

    // 6. A separator closes the open run.
    if (SEPARATOR.test(line)) {
      if (this.#run === null) return null;
      this.#closeRun();
      return "separator";
    }

    // 7. A movement under an open run (AC8–AC11, AC49–AC51). Every leading bullet comes off (AC70, minor 371).
    if (this.#run !== null && this.#run.kind !== "list") {
      // Minor 280 (AC67): a bare "for time" is the run's note. The colon form only before the run's first movement:
      // after them, "For Time:" heads a new block and closes the run, as before (final review).
      const bare = movementTextOf(line).trim();
      const runId = this.#run.id;
      const noMovementYet = () => !this.#items.some((it) => it.run === runId);
      if (BARE_FOR_TIME.test(bare) && (!bare.endsWith(":") || noMovementYet())) return "note";
      // #262, #279: 10.4's "20 Minute Cap stays a note" also holds inside a run: every recognized Time Cap or AMRAP line
      // ("15 Minute Cap", "15 Min.Cap", "Time Cap 12:00") is the section's note and the run stays open. A label
      // ("Time cap: 12:00", "AMRAP 12:") closes the run, as "For Time:" does after the movements (owner ruling 2026-11-05).
      // AC69 (minor 370, owner decision 2026-11-13): before the run's first movement a label is a note too, and keeps it.
      // Minor 562 (owner decision 2026-11-14): only for a scheme or rounds run. A sets run ("4 Sets") closes at the label;
      // its line goes to the note before the label, as AC68 does for a replaced lead-in.
      const open = this.#run;
      const setsRun = open.kind === "lead-in" && open.sets === true;
      if (isCapOrAmrapLine(bare) && (!isCapOrAmrapLabel(bare) || (noMovementYet() && !setsRun))) return "note";
      if (setsRun && isCapOrAmrapLine(bare) && noMovementYet()) {
        if (open.line !== undefined) this.#replacedLeadIn = { line: open.line, at: open.noteAt };
        return null;
      }
      // Item 74: a trailing "+" ("200 Meter Run+") joins the next line in the app; it is never part of a name.
      // AC60: a load after " @ " goes last in the note; the rest of the line is read as before.
      const { text: raw, load, forTime } = splitMovement(movementTextOf(line).replace(TRAILING_PLUS, ""));
      const loadNote = load === null ? [] : [load];
      const forTimeNote = forTime === null ? [] : [forTime];
      // Final review of minor 215: a line that only reads as structure once its "for time" is off ("Rounds for time",
      // with no count) is the run's note and keeps it open. A scheme or lead-in with "for time" ("21-15-9 for time",
      // "3 Rounds for time") never gets here: steps 4–5 open its run (minor 283).
      // Code review: AC8's movement test counts the words as written, "for time" included, so a cue sentence that ends in
      // it ("Finish with a 1 mile run for time") stays a note and closes the run, as before minor 215. An "A + B" line is
      // tested part by part below (AC51), as before.
      if (forTime !== null && !PLUS.test(raw) && !isMovementText(`${raw} ${forTime}`)) return null;
      if (forTime !== null && (!isMovementText(raw) || isStructureName(raw))) return "note";
      // AC49: lines that describe the interval go to the note and keep the run open.
      // A parenthesized cue ("(each leg)") is a note too.
      if (isNotMovement(raw)) return "note";
      // AC51: "A + B" with a rep form on every side is one exercise per side; a load belongs to the last side.
      // A part's own "for time" ("10 Squats for time + 10 Burpees") is that part's note; the line's goes to every part.
      const parts = raw.split(PLUS).map((part) => takeForTime(part));
      if (parts.length > 1 && parts.every((p) => isMovementText(p.text) && repFormOf(p.text) !== null)) {
        const run = this.#run;
        parts.forEach((part, i) =>
          this.#pushMovement(run, part.text, repFormOf(part.text), [
            ...(part.forTime === null ? [] : [part.forTime]),
            ...forTimeNote,
            ...(i === parts.length - 1 ? loadNote : []),
          ]),
        );
        return "movement";
      }
      // AC50: "Max Cal X with remaining time" → X, with "Max Cal, with remaining time" as its note.
      // "Max" is a rep count, never part of a name: "Max Hang" is Hang (owner, 2026-10-24; replaces item 70's fix).
      const max = MAX_LINE.exec(raw);
      if (max && isMovementText(max[2]!)) {
        this.#pushMovement(this.#run, max[2]!, null, [maxNote(max), ...forTimeNote, ...loadNote], MAX_CAL.test(max[1]!));
        return "movement";
      }
      // Spec 05.3 AC36: "20 Cal Row" → Row, with "20 Cal" as its note and the calories hint.
      const cal = leadingCalorieOf(raw);
      if (cal) {
        this.#pushMovement(this.#run, cal.movement, null, [cal.measure, ...forTimeNote, ...loadNote], true);
        return "movement";
      }
      // AC48: coaching text after "N Sets, 1 Set Every M:SS" ("Build to a heavy 5") is a note, not an exercise.
      if (this.#run.kind === "lead-in" && this.#run.strict && repFormOf(raw) === null && !LEADING_MEASURE.test(raw)) return "note";
      if (!isMovementText(raw)) return null;
      this.#pushMovement(this.#run, raw, repFormOf(raw), [...forTimeNote, ...loadNote]);
      return "movement";
    }

    // 8. A bare bullet with a rep form, or a Max form, is a rowless item (AC10, AC50). It closes an AC62 list. One bullet
    // makes the line bulleted; every leading bullet comes off its text (AC70, minor 371).
    if (BULLET.test(line)) {
      this.#closeRun();
      const { text, load, forTime } = splitMovement(movementTextOf(line).replace(TRAILING_PLUS, ""));
      const item = rowlessItemOf(text, { max: "any", counted: false });
      // Code review: "- 3 Rounds for time" is structure, never an exercise named "Rounds".
      if (!item || (forTime !== null && isStructureName(item.name))) return null;
      this.#pushItem({ ...item, noteLines: [...item.noteLines, ...(forTime === null ? [] : [forTime]), ...(load === null ? [] : [load])], run: null });
      return "movement";
    }

    // 9. AC62 (owner ruling 2026-10-26): inside a section, a counted line with no lead-in is a rowless exercise.
    return section && this.#countedLine(line) ? "movement" : null;
  }

  /**
   * AC62: an un-bulleted line starting with reps, calories or a distance is a rowless exercise; consecutive ones are one
   * list (a superset). "A + B" is one exercise per side (AC51). Reached only inside a non-Warmup section, outside a run,
   * before a variant label.
   */
  #countedLine(line: string): boolean {
    const { text, load, forTime } = splitMovement(line.replace(TRAILING_PLUS, ""));
    if (isNotMovement(text)) return false;
    // A part's own "for time" is that part's note (minor 108 on "A for time + B"); the line's goes to every part.
    const parts = text.split(PLUS).map((part) => takeForTime(part));
    const items = parts.map((part) => rowlessItemOf(part.text, { max: "calories", counted: true }));
    if (items.some((it) => it === null)) return false;
    if (this.#run?.kind !== "list") this.#run = { id: ++this.#runs, kind: "list" };
    const run = this.#run.id;
    const forTimeNote = forTime === null ? [] : [forTime];
    items.forEach((it, i) => {
      const own = parts[i]!.forTime === null ? [] : [parts[i]!.forTime!];
      const lastLoad = load !== null && i === items.length - 1 ? [load] : [];
      this.#pushItem({ ...it!, noteLines: [...it!.noteLines, ...own, ...forTimeNote, ...lastLoad], run });
    });
    return true;
  }

  #pushItem(item: Omit<MutableItem, "nameKey" | "section">): void {
    this.#items.push({ ...item, nameKey: nameKeyOf(item.name), section: this.#section });
  }

  /** One movement under an open run (AC8–AC11): rows from the run, the rep form or leading distance as its note. */
  #pushMovement(
    run: Exclude<Run, { kind: "list" }>,
    text: string,
    form: RepForm | null,
    extraNotes: readonly string[] = [],
    calories = false,
  ): void {
    const noteLines: string[] = [];
    let name = text;
    if (form) {
      name = form.name;
      if (run.kind === "scheme") noteLines.push(form.text);
      else if (form.note) noteLines.push(form.note);
    } else if (!calories) {
      const measure = LEADING_MEASURE.exec(text);
      if (measure) noteLines.push(measure[1]!);
    }
    noteLines.push(...extraNotes);
    // Minor 88: a calorie line under a scheme takes the scheme's row count, never its reps (AC36: no reps or target).
    const rows =
      run.kind === "scheme"
        ? run.reps.map((r) => (calories ? { repsLow: null, repsHigh: null } : { repsLow: r, repsHigh: r }))
        : Array.from({ length: run.n }, () => form?.reps ?? { repsLow: null, repsHigh: null });
    const repsText = run.kind === "scheme" ? (calories ? null : run.text) : (form?.text ?? null);
    this.#pushItem({ name, rows, quickReps: null, repsText, noteLines, run: run.id, calories });
  }
}

export function readWorkoutText(raw: string): ReadResult {
  const clean = cleanWorkoutText(raw);
  return new WorkoutTextReader(clean).read();
}
