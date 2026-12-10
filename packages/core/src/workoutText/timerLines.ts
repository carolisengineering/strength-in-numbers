/** Spec 10.7 — the timer-line rules: a section's score kind and timer from its badge and note lines (refactor PR 13a). */
import type { SectionTimer } from "../dto/section-timer.js";
import { TIMER_CAP_SECONDS_MAX, TIMER_ROUND_SECONDS_MAX, TIMER_ROUNDS_MAX } from "../dto/section-timer.js";
import { collapseLine, movementTextOf, BARE_FOR_TIME } from "./patterns.js";
import { badgeText } from "./clean.js";

/** Spec 10.7 AC45: how a section is scored, which decides which timer lines count. */
export type ScoreKind = "time" | "rounds-reps" | "other";

const SCORE_LINE = /^score\s*:/i;
const ROUNDS_WORD = /\brounds\b/i;
const TIME_WORD = /\btime\b/i;

/**
 * Spec 10.7 AC45: the badge wins (`TIME` → time, any `ROUNDS` part → rounds-reps, both → null, else other); with no
 * badge the first `Score:` note line decides (`rounds` before `time`); neither → null.
 */
export function scoreKindOf(badge: string | null, noteLines: readonly string[]): ScoreKind | null {
  // #264, #272: any case, spacing or leading bullets read as the timer rules read them.
  return scoreKindOfLines(badge, noteLines.map(timerLine));
}

/**
 * `scoreKindOf` over lines already passed through `timerLine`, so `sectionTimerOfLines` (for `sectionTimerOf` and
 * `timerOfBadges`) normalizes them once.
 */
function scoreKindOfLines(badge: string | null, lines: readonly string[]): ScoreKind | null {
  if (badge !== null) {
    const parts = badgeText(collapseLine(badge)).split("/");
    const time = parts.includes("TIME");
    const rounds = parts.includes("ROUNDS");
    if (time && rounds) return null;
    return time ? "time" : rounds ? "rounds-reps" : "other";
  }
  const score = lines.find((l) => SCORE_LINE.test(l));
  if (score === undefined) return null;
  return ROUNDS_WORD.test(score) ? "rounds-reps" : TIME_WORD.test(score) ? "time" : "other";
}

// Spec 10.7 §6.8: whole-line timer patterns. `\s*` wherever Live Text may drop a space; a trailing period or colon is
// allowed on every pattern (#261, #275: `AMRAP 12:` is safe, `CLOCK` needs two digits after the colon), as are
// `N-Minute` and `Min.`, a hyphen or an en dash wherever a dash may stand, and `Min.Cap` with no space (#271).
// Anchored, no nested quantifiers, and run on collapsed lines (#264), so matching stays linear.
const MINUTE_WORD = String.raw`(?:min|mins|minute|minutes)\.?`;
const DASH = "[-–]";
const N_MINUTES = String.raw`(\d{1,3})\s*${DASH}?\s*${MINUTE_WORD}`;
/** A lead pattern's bare number, with its minute word optional (`AMRAP 12`, `AMRAP 12-Minute`). */
const LEAD_MINUTES = String.raw`(\d{1,3})(?:\s*${DASH}?\s*${MINUTE_WORD})?`;
/** Between a tail's minute word and `cap` / `amrap`: a space, optional only right after `Min.` (#271). */
const TAIL_GAP = String.raw`(?:\s+|(?<=\.)\s*)`;
const CLOCK = String.raw`(\d{1,3}):([0-5]\d)`;
const LINE_END = String.raw`[.:]?$`;
const SET_TIMER_LINE = new RegExp(String.raw`^(\d{1,3})\s*sets?\s*,\s*1\s*set\s+every\s+${CLOCK}${LINE_END}`, "i");
export const TIME_CAP_LEAD = new RegExp(String.raw`^time\s*cap\s*[:\-–]?\s*(?:${CLOCK}|${LEAD_MINUTES})${LINE_END}`, "i");
export const TIME_CAP_TAIL = new RegExp(String.raw`^${N_MINUTES}${TAIL_GAP}(?:time\s+)?cap${LINE_END}`, "i");
export const AMRAP_LEAD = new RegExp(String.raw`^amrap\s*[:\-–]?\s*(?:${CLOCK}|${LEAD_MINUTES})${LINE_END}`, "i");
export const AMRAP_TAIL = new RegExp(String.raw`^${N_MINUTES}${TAIL_GAP}amrap${LINE_END}`, "i");
/**
 * #264, #265, #276: a note line as the timer rules read it: collapsed, with its leading bullets off, and a whole-text
 * bold pair after them as a movement line loses it (AC71; minor 597: `- **12 Minute Cap**`). The note keeps its text (D10).
 * Inside a run the caller has already stripped the bullets (`bare`, the run branch); stripping again is harmless, and
 * the shared helper is what minor 374's test pins (minor 749).
 */
export const timerLine = (line: string) => movementTextOf(collapseLine(line));

const inRange = (n: number, max: number) => n >= 1 && n <= max;

/** A lead match's seconds: groups 1–2 are `M:SS`, group 3 a bare number of minutes. */
const leadSeconds = (m: RegExpExecArray) => (m[3] !== undefined ? Number(m[3]) * 60 : Number(m[1]) * 60 + Number(m[2]));

/** The seconds of the first line matching a lead or tail pattern within 1..`TIMER_CAP_SECONDS_MAX`, or null. */
function firstCap(noteLines: readonly string[], lead: RegExp, tail: RegExp): number | null {
  for (const line of noteLines) {
    const l = lead.exec(line);
    const t = l ? null : tail.exec(line);
    const seconds = l ? leadSeconds(l) : t ? Number(t[1]) * 60 : null;
    if (seconds !== null && inRange(seconds, TIMER_CAP_SECONDS_MAX)) return seconds;
  }
  return null;
}

function setTimerOf(noteLines: readonly string[]): SectionTimer | null {
  for (const line of noteLines) {
    const m = SET_TIMER_LINE.exec(line);
    if (!m) continue;
    const rounds = Number(m[1]);
    const roundSeconds = Number(m[2]) * 60 + Number(m[3]);
    if (inRange(rounds, TIMER_ROUNDS_MAX) && inRange(roundSeconds, TIMER_ROUND_SECONDS_MAX)) return { format: "set_timer", rounds, roundSeconds };
  }
  return null;
}

/**
 * Spec 10.7 AC46–AC48, AC51, AC52: the section's timer from its badge and note lines, or null. A time score reads a
 * Set Timer, then a capped Time Cap, then a bare For Time; a rounds-reps score reads AMRAP; nothing else is timed. A
 * line out of range is not a match. The lines stay in the note (D10).
 */
export function sectionTimerOf(badge: string | null, rawLines: readonly string[]): SectionTimer | null {
  return sectionTimerOfLines(badge, rawLines.map(timerLine));
}

/** `sectionTimerOf` over lines already passed through `timerLine`, so `timerOfBadges` normalizes them once (#281). */
function sectionTimerOfLines(badge: string | null, noteLines: readonly string[]): SectionTimer | null {
  const kind = scoreKindOfLines(badge, noteLines);
  if (kind === "time") {
    const set = setTimerOf(noteLines);
    if (set) return set;
    const cap = firstCap(noteLines, TIME_CAP_LEAD, TIME_CAP_TAIL);
    if (cap !== null) return { format: "time_cap", capSeconds: cap };
    return noteLines.some((l) => BARE_FOR_TIME.test(l)) ? { format: "time_cap", capSeconds: null } : null;
  }
  if (kind === "rounds-reps") {
    const cap = firstCap(noteLines, AMRAP_LEAD, AMRAP_TAIL);
    return cap === null ? null : { format: "amrap", capSeconds: cap };
  }
  return null;
}

/**
 * #267 (owner ruling 2026-11-04): when a header's copies show different badges, the first that times the section wins;
 * with no badge the note's `Score:` line decides (AC45). A badge that times nothing is never overruled by it (#273).
 */
export function timerOfBadges(badges: readonly string[], notes: readonly string[]): SectionTimer | null {
  const lines = notes.map(timerLine);
  if (badges.length === 0) return sectionTimerOfLines(null, lines);
  for (const b of badges) {
    const timer = sectionTimerOfLines(b, lines);
    if (timer) return timer;
  }
  return null;
}
