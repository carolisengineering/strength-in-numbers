// Spec 10.4 §6.1 — the patterns cleaning, the timer rules and the reader share (refactor PR 13a split them out of `workoutText.ts`).

// C0 controls, DEL, C1 controls and the zero-width space / word joiner; `\s` covers NBSP and BOM.
// eslint-disable-next-line no-control-regex -- turning control characters into spaces is the point
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u200b\u2060]/g;

/** Control characters become spaces, whitespace runs collapse to one space, ends trimmed. */
export function collapseLine(line: string): string {
  return line.replace(CONTROLS, " ").replace(/\s+/g, " ").trim();
}

/** A digit, and a letter in any script: written once for cleaning and the reader (refactor PR 13b). */
export const DIGIT = /\d/;
export const LETTER = /\p{L}/u;

/** #276: every leading bullet (a bullet, then any mix of bullets and spaces), so `- - 15 Minute Cap` reads as a cap. */
const LEADING_BULLETS = /^[-•*][-•*\s]*/;
/** AC71 (minor 563): a bulleted line whose whole text is markdown bold ("* **10 Squats**", "- __10 Squats__"). */
// The inside never holds the marker again, so two bold spans on one line ("**10 Squats** then **10 Lunges**") are
// not one pair (code review).
const BULLETED_BOLD = /^[-•*][-•*\s]*?(\*\*|__)(\S(?:(?:(?!\1).)*\S)?)\1\s*$/;
/** A movement line's text: every leading bullet off (AC70), and a whole-text bold pair after them (AC71). */
export const movementTextOf = (line: string): string => BULLETED_BOLD.exec(line)?.[2] ?? line.replace(LEADING_BULLETS, "");

export const HEADING_WORDS: readonly string[] = [
  "Warmup", "Warm-up", "Warm up", "Strength", "Accessory", "Accessories", "Conditioning", "Metcon", "Finisher",
  "Cooldown", "Cool down", "Core", "Skill", "Mobility", "Gymnastics",
];

// The title must hold a non-space character: `Workout: " "` is a note, like `Workout: ""`.
const WORKOUT_TITLE = /^workout\s*:\s*["“”]\s*(\S(?:.*\S)?)\s*["“”]$/i;
const HEADING_SET = new Set(HEADING_WORDS.map((w) => w.toLowerCase()));

/** A heading line less one trailing colon and the spaces before it (minor 991: the strict and forced headers share it). */
export function bareHeading(line: string): string {
  return line.endsWith(":") ? line.slice(0, -1).trimEnd() : line;
}

/**
 * A `Workout: "X"` title or a known section word: a header even without its badge. The section it starts, or null
 * (refactor PR 13b: the reader's `headingOf` starts with it, so the rule is written once).
 */
export function strictHeadingOf(line: string): { name: string; workout: boolean } | null {
  const titled = WORKOUT_TITLE.exec(line);
  if (titled) return { name: titled[1]!, workout: true };
  const bare = bareHeading(line);
  if (HEADING_SET.has(bare.toLowerCase())) return { name: bare, workout: false };
  return null;
}

/** A `Workout: "X"` title or a known section word: a header even without its badge. */
export function isStrictHeading(line: string): boolean {
  return strictHeadingOf(line) !== null;
}
/**
 * Minor 280 (AC67): a line that is only "for time" (after any bullet) under an open run is the run's note (the reader's
 * step 7, `read.ts`), and an uncapped For Time timer (`timerLines.ts`).
 */
export const BARE_FOR_TIME = /^for time\s*[:.!]?$/i; // OCR may add a space or a period (code review)
