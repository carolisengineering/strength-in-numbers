/** Spec 10.4 §6.1 — cleaning a pasted Live Text: the furniture lines, the screenshot overlap and the badges (refactor PR 13a). */
import { collapseLine, isStrictHeading } from "./patterns.js";

/** The paste box's limit (Phase B); the reader itself accepts any length. */
export const IMPORT_TEXT_MAX = 40_000;

/**
 * A status-bar time; AC42: optionally one icon after it (a space and ≤ 3 characters with no letter or digit).
 * AC55: the muted bell also reads as one digit stuck on (`3:524`), one letter after a space (`3:52 A`), or an
 * icon in front (`€ 3:53`) — never a bullet mark, so `- 1:30` stays a line of the workout.
 */
export const CLOCK_LINE = /^(?:[^\p{L}\p{N}\s\-*•]{1,3} )?\d{1,2}:\d{2}(?:\d|(?: ?[AP]M)?(?: (?:[^\p{L}\p{N}\s]{1,3}|\p{L}))?)$/iu;
export const RESULTS_LINE = /^RESULTS \(\d{1,6}\)$/i;
export const BADGE_LINES: readonly string[] = ["NO SCORE", "WEIGHT", "TIME", "REPS", "ROUNDS", "DISTANCE", "CALORIES", "LOAD", "Log result"];
export const GYM_LINES: readonly string[] = ["HIRAYA TRAINING HOUSE", "HIRAYA", "TRAINING HOUSE"];
export const NAV_LINES: readonly string[] = ["Home", "Schedule", "Workouts", "Social"];
/** AC56: the cellular network names a status bar shows. */
export const NETWORK_NAMES: readonly string[] = ["LTE", "5G", "5G+", "5GE", "4G", "3G"];

/** AC45: the badges that sit beside a section header ("Log result" is a button, not a badge). */
const HEADER_BADGES = new Set(BADGE_LINES.filter((l) => l !== "Log result").map((l) => l.toLowerCase()));
const FURNITURE = new Set([...BADGE_LINES, ...GYM_LINES, ...NAV_LINES].map((l) => l.toLowerCase()));
const LINE_BREAK = /\r\n|\r|\n/;
const ALNUM = /[\p{L}\p{N}]/u;
const LATIN_OR_DIGIT = /[A-Za-z0-9\u00C0-\u024F]/;
/** Outside printable ASCII (lines are collapsed first, so no control characters remain). */
const NON_ASCII = /[^ -~]/;
/** The signal-strength bars as Live Text reads them: a dot, then up to three bar-like characters. */
const SIGNAL_BARS = /^[•·][•·.0oOlI|]{0,3}$/;
const DIGIT_CHAR = /\d/;
const DIGIT_START = /^\d/;
/** AC57: the trophy icon as Live Text reads it (`Y'`, `只'`). */
const TROPHY_MAX = 3;
/** Something other than a plain ASCII letter, digit or space. */
const TROPHY_MARK = /[^A-Za-z0-9 ]/;
const SCORE_WORDS_MAX = 6;

/**
 * The index of the first line after `i` that is not status-bar chrome (a clock, the cellular bar, an icon), or -1. Only
 * reached for a line right after `RESULTS (n)` that starts with a digit; such a line is never chrome, so the scans
 * never overlap. `all` is collapsed.
 */
function nextTextLine(all: readonly string[], i: number): number {
  for (let j = i + 1; j < all.length; j++) {
    const l = all[j]!;
    if (!CLOCK_LINE.test(l) && !isStatusBarLine(l) && !isIconLine(l)) return j;
  }
  return -1;
}

/** Screen icons read as text are short; a longer line with no Latin letter is someone's text (a note in another script). */
const ICON_MAX_LENGTH = 8;

// Items 77 and 112, minor 222: the line predicates take a line already collapsed by `collapseLine`
// (`cleanWorkoutText` collapses each line once). `isFurnitureLine` alone takes a raw line (Spec 10.4 §6.7).

/**
 * AC43: a status-bar or tab-bar icon read as text, dropped anywhere: a short line with no letter or digit in any script,
 * or the signal bars. `l` is collapsed.
 */
export function isIconLine(l: string): boolean {
  // Plain ASCII marks ("***", "---", "|") are the author's separators, not icons.
  return l !== "" && l.length <= ICON_MAX_LENGTH && ((!ALNUM.test(l) && NON_ASCII.test(l)) || SIGNAL_BARS.test(l));
}

/**
 * AC43 (item 71): Live Text also reads icons as short words in another script ("口", "الهه"). Such a line is an
 * icon only beside the screen's chrome (see `nearChrome`); elsewhere it is someone's text ("Жим").
 */
function isScriptIconLine(l: string): boolean {
  return l.length <= ICON_MAX_LENGTH && !LATIN_OR_DIGIT.test(l) && NON_ASCII.test(l);
}

const NETWORK = new Set(NETWORK_NAMES.map((n) => n.toLowerCase()));
/** Before the network name: the signal bars, as bar-like characters (`•ll`, `Il`, `all`, `•ill`). */
const SIGNAL_TOKEN = /^[•·.0oOlIia|]{1,4}$/;
/** After it: a network suffix or the battery (`UW`, `O`, `C`). */
const STATUS_TAIL_MAX = 3;
/** With no bars before the network name: only a battery or suffix mark (`O`, `C`, `UW`), never a word like `Row`. */
const STATUS_TAIL_MAX_NO_BARS = 2;

/** AC56: the cellular status bar as Live Text reads it (`•ll LTE O`, `all LTE L`, `ll 5G UW`): dropped anywhere. `l` is collapsed. */
export function isStatusBarLine(l: string): boolean {
  const tokens = l.split(" ");
  if (tokens.length < 2 || tokens.length > 3) return false;
  const network = tokens.findIndex((t) => NETWORK.has(t.toLowerCase()));
  if (network < 0) return false;
  // Minor 107: with no bars before it (they can read on their own line), the network name heads the status bar only
  // when what follows is a battery or suffix mark (`LTE O`, `5G UW`), so "LTE Row" and "3G Run" are someone's lines.
  const tailMax = network === 0 ? STATUS_TAIL_MAX_NO_BARS : STATUS_TAIL_MAX;
  return tokens.every((t, i) => i === network || (i < network ? SIGNAL_TOKEN.test(t) : t.length <= tailMax));
}

/** AC45, AC58: a header badge, or badge words joined by `/` (`ROUNDS/REPS`). `Log result` is a button, never a badge. `l` is collapsed. */
export function isBadgeLine(l: string): boolean {
  return l.split("/").every((p) => HEADER_BADGES.has(p.trim().toLowerCase()));
}

export function isFurnitureLine(line: string): boolean {
  const l = collapseLine(line);
  return furnitureLine(l, isBadgeLine(l));
}
/** Spec 10.7 AC44: a badge line as one key, its parts trimmed, uppercased and joined by `/` (`rounds / reps` → `ROUNDS/REPS`). */
export function badgeText(line: string): string {
  return line
    .split("/")
    .map((p) => p.trim().toUpperCase())
    .join("/");
}

/** `badge` is `isBadgeLine(l)`, which the cleaning loop computes once per line. */
function furnitureLine(l: string, badge: boolean): boolean {
  return CLOCK_LINE.test(l) || RESULTS_LINE.test(l) || FURNITURE.has(l.toLowerCase()) || isIconLine(l) || isStatusBarLine(l) || badge;
}

const NAV = new Set(NAV_LINES.map((l) => l.toLowerCase()));
/** The status bar sits just under the clock line (at most one line of text before its last icon), the tab bar's icons between its labels. */
const STATUS_BAR_TEXT_LINES = 1;

const LOOK_ALIKES: Readonly<Record<string, string>> = { "0": "o", "9": "g", "1": "l", "|": "l", "5": "s" };
/** Letters whose two cases differ only in size, so Live Text can read either, plus the capitals of the look-alikes' letters. */
const SAME_SHAPE_UPPER = /[COSUVWXZGL]/g;
/**
 * AC44: the overlap compares lines through this key, so Live Text's look-alike misreads ("90s" / "g0s" / "gos") still
 * match. Case is kept otherwise (item 72): "1:30 REST" and "1:30 Rest" are different lines.
 */
export function ocrKey(line: string): string {
  return collapseLine(line)
    // AC59: Live Text reads one word two ways ("We're" / "Were", "weeks" / "week's").
    .replace(/['’‘`]/g, "")
    .replace(SAME_SHAPE_UPPER, (c) => c.toLowerCase())
    .replace(/[0915|]/g, (c) => LOOK_ALIKES[c]!);
}

export interface CleanResult {
  /** Collapsed, non-empty, furniture and overlap removed, in order. */
  readonly lines: readonly string[];
  /** Chunks left after dropping those that clean to nothing. */
  readonly chunks: number;
  /** Non-empty input lines. */
  readonly input: number;
  /** Dropped as furniture (clock lines included). */
  readonly furniture: number;
  /** Removed as boundary overlap (a dropped partial line included). */
  readonly overlap: number;
  /** AC45: parallel to `lines`; true for a line directly above a header badge in its own screenshot. */
  readonly tagged: readonly boolean[];
  /**
   * Spec 10.7 AC44: parallel to `lines`; every distinct badge (`badgeText`) seen beside a tagged header, overlap twins
   * included (#270), in reading order; `[]` for an untagged line.
   */
  readonly badges: readonly (readonly string[])[];
}

const wordCount = (s: string) => s.split(" ").length;
/** The character just outside a fragment is not a letter or digit (a space, a comma, nothing). */
const boundaryAt = (s: string, i: number) => i < 0 || i >= s.length || !ALNUM.test(s[i]!);

/** `frag` is the end of `line`, starting at a word boundary, ≥ 2 words. */
function isSuffixFragment(line: string, frag: string): boolean {
  return frag.length < line.length && wordCount(frag) >= 2 && line.endsWith(frag) && boundaryAt(line, line.length - frag.length - 1);
}

/** `frag` is the start of `line`, ending at a word boundary, ≥ 2 words. */
function isPrefixFragment(line: string, frag: string): boolean {
  return frag.length < line.length && wordCount(frag) >= 2 && line.startsWith(frag) && boundaryAt(line, frag.length);
}

/**
 * AC4: the largest k for which A's last k lines repeat B's first k (the first pair may be B's
 * suffix fragment, the last pair A's cut-off prefix). Returns how many lines to drop from A's end
 * (0 or 1) and from B's start, or null when nothing overlaps.
 */
function overlapAt(a: readonly string[], b: readonly string[]): { dropA: number; dropB: number } | null {
  for (let k = Math.min(a.length, b.length); k >= 1; k--) {
    const off = a.length - k;
    const firstA = a[off]!;
    const firstB = b[0]!;
    const lastA = a[a.length - 1]!;
    const lastB = b[k - 1]!;
    if (k === 1) {
      if (firstA === firstB || isSuffixFragment(firstA, firstB)) return { dropA: 0, dropB: 1 };
      if (isPrefixFragment(firstB, firstA)) return { dropA: 1, dropB: 0 };
      continue;
    }
    // The first pair is the cheap check, so most k fail before the O(k) middle scan.
    if (firstA !== firstB && !isSuffixFragment(firstA, firstB)) continue;
    let middle = true;
    for (let j = 1; j < k - 1 && middle; j++) middle = a[off + j] === b[j];
    if (!middle) continue;
    if (lastA === lastB) return { dropA: 0, dropB: k };
    if (isPrefixFragment(lastB, lastA)) return { dropA: 1, dropB: k - 1 };
  }
  return null;
}

interface CleanLine {
  readonly text: string;
  tagged: boolean;
  /** Spec 10.7 AC44: every distinct badge seen beside this header, in reading order. */
  badges: string[];
}

/** Two badges stacked under one header as one key, their distinct parts joined by `/` (`REPS` + `TIME` → `REPS/TIME`). */
function joinBadges(a: string, b: string): string {
  return [...new Set([...a.split("/"), ...b.split("/")])].join("/");
}

/** Appends each of `from` that `into` lacks, in order. */
export function addBadges(into: string[], from: readonly string[]): void {
  for (const b of from) if (!into.includes(b)) into.push(b);
}

export function cleanWorkoutText(raw: string): CleanResult {
  let input = 0;
  let furniture = 0;
  let previous = "";
  const chunks: CleanLine[][] = [[]];
  const all = raw.split(LINE_BREAK).map(collapseLine).filter((l) => l !== "");
  const nav = all.map((l) => NAV.has(l.toLowerCase()));
  // A tab bar is several of its words close together (icons between); one "Home" in the text is an at-home label.
  /** A tab-bar label with another label at most `reach` lines before or after it. */
  const navNear = (i: number, reach: number) => {
    if (!nav[i]) return false;
    for (let d = 1; d <= reach; d++) if (nav[i - d] === true || nav[i + d] === true) return true;
    return false;
  };
  // The status-bar window resets on two labels within two lines, as before.
  const navRun = nav.map((_, i) => navNear(i, 2));
  // Minor 84: an icon is chrome only beside a label of a tab bar. Reach 3 lets an icon read as two lines sit
  // between two labels (`Home`, `口`, `凸`, `Workouts`).
  const tabBar = nav.map((_, i) => navNear(i, 3));
  const badge = all.map(isBadgeLine);
  // The header the last badge went to, until a line of text or a clock line: a badge right under it stacks (code review).
  let stackOn: CleanLine | null = null;
  // Lines of text kept since the last clock line; icons and other furniture don't count.
  let textSinceClock = Infinity;
  // Lines of text kept since the last tab-bar line (or the paste's start): a status bar sits at a screenshot's top.
  let textSinceNav = 0;
  for (const [i, line] of all.entries()) {
    input++;
    // Minor 84: only a neighbor that is part of a tab bar counts, never an author's lone "Home".
    const nearChrome = textSinceClock <= STATUS_BAR_TEXT_LINES || tabBar[i - 1] === true || tabBar[i + 1] === true;
    const after = previous;
    previous = line;
    const chunk = chunks[chunks.length - 1]!;
    if (navRun[i]) textSinceNav = 0;
    if (CLOCK_LINE.test(line)) {
      furniture++;
      // #168: a bare time inside the workout text ("4:00" under a time cap) still splits screenshots (AC42), but only a
      // clock at the top opens the status-bar window, so a short non-Latin name after a mid-text time is kept.
      textSinceClock = textSinceNav === 0 ? 0 : Infinity;
      stackOn = null;
      chunks.push([]);
      continue;
    }
    if (badge[i]) {
      // A badge that opens a screenshot belongs to the header that ended the one before.
      const before = chunk.length > 0 ? chunk : [...chunks].reverse().find((c) => c.length > 0);
      const above = before?.[before.length - 1];
      if (above) {
        above.tagged = true;
        // Badge lines stacked in one screenshot are one badge the OCR split (`TIME` + `ROUNDS` reads as `TIME/ROUNDS`, AC45).
        const text = badgeText(line);
        const last = stackOn === above ? above.badges.pop() : undefined;
        addBadges(above.badges, [last === undefined ? text : joinBadges(last, text)]);
        stackOn = above;
      }
    }
    // AC57: the trophy just above "RESULTS (n)" and the card's score just below it ("49", "3 + 0", "5 @ 130 Lbs").
    // The trophy reads with a mark (`Y'`, `只'`); a plain short word there (`Run`, `Rx`) is the card's text.
    const trophy = line.length <= TROPHY_MAX && !DIGIT_CHAR.test(line) && TROPHY_MARK.test(line) && RESULTS_LINE.test(all[i + 1] ?? "");
    // A line with a badge under it is a header ("12 Days of Christmas" on a card with no score yet), never a score;
    // status-bar lines and clocks can sit between the two.
    const score =
      RESULTS_LINE.test(after) && DIGIT_START.test(line) && wordCount(line) <= SCORE_WORDS_MAX && badge[nextTextLine(all, i)] !== true;
    if (furnitureLine(line, badge[i]!) || (nearChrome && isScriptIconLine(line)) || trophy || score) {
      furniture++;
      continue;
    }
    chunk.push({ text: line, tagged: false, badges: [] });
    stackOn = null;
    textSinceClock++;
    textSinceNav++;
  }
  const kept = chunks.filter((c) => c.length > 0);
  // A strict header cut off at a screenshot's bottom edge (its badge out of frame) still heads its section.
  for (const c of kept.slice(0, -1)) {
    const last = c[c.length - 1]!;
    if (isStrictHeading(last.text)) last.tagged = true;
  }
  let overlap = 0;
  for (let i = 1; i < kept.length; i++) {
    let p = i - 1;
    while (p > 0 && kept[p]!.length === 0) p--;
    const a = kept[p]!;
    const b = kept[i]!;
    if (a.length === 0) continue;
    const cut = overlapAt(
      a.map((l) => ocrKey(l.text)),
      b.map((l) => ocrKey(l.text)),
    );
    if (cut === null) continue;
    // A removed twin hands its header tag, and its badges (10.7 AC44, #270), to the copy that stays (a header whose badge
    // was cut off, or one whose copies show different badges).
    const off = a.length - cut.dropA - cut.dropB;
    for (let j = 0; j < cut.dropB; j++) {
      if (!b[j]!.tagged) continue;
      a[off + j]!.tagged = true;
      addBadges(a[off + j]!.badges, b[j]!.badges);
    }
    // A cut-off last line of A gives way to B's full line, which stays (item 75).
    if (cut.dropA === 1 && a[a.length - 1]!.tagged) {
      const stays = b[cut.dropB]!;
      stays.tagged = true;
      // The cut-off copy came first, so its badges go first.
      const badges = [...a[a.length - 1]!.badges];
      addBadges(badges, stays.badges);
      stays.badges = badges;
    }
    a.splice(a.length - cut.dropA, cut.dropA);
    b.splice(0, cut.dropB);
    overlap += cut.dropA + cut.dropB;
  }
  const flat = kept.flat();
  return {
    lines: flat.map((l) => l.text),
    tagged: flat.map((l) => l.tagged),
    badges: flat.map((l) => (l.tagged ? l.badges : [])),
    chunks: kept.length,
    input,
    furniture,
    overlap,
  };
}
