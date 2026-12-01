/**
 * The one control-character rule for user text: every C0 character (0x00–0x1f) and DEL (0x7f) is a control. A note
 * (multi-line prose) keeps TAB, LF and CR; a name or title (one line) keeps none. The schemas refuse with
 * `CONTROL_CHARS_MESSAGE`; the Hevy import strips instead (`stripControls`).
 *
 * A plain function, not a regex literal, so it can be reused outside Zod (the seed input schema, Spec 03.1 §6.3, and
 * the 03.2 custom-create endpoint both apply it).
 */

/** The 422 message every text schema refuses with (#57: a module constant). */
export const CONTROL_CHARS_MESSAGE = "control characters not allowed";

/** True when `code` is a control; with `keepWhitespace`, TAB, LF and CR are not. */
export function isControlCode(code: number, keepWhitespace: boolean): boolean {
  if (keepWhitespace && (code === 0x09 || code === 0x0a || code === 0x0d)) return false;
  return code <= 0x1f || code === 0x7f;
}

function hasNoControls(s: string, keepWhitespace: boolean): boolean {
  for (let i = 0; i < s.length; i += 1) {
    if (isControlCode(s.charCodeAt(i), keepWhitespace)) return false;
  }
  return true;
}

/** A one-line text: no C0 character and no DEL. */
export const noControlChars = (s: string): boolean => hasNoControls(s, false);

/** Like `noControlChars`, but permits TAB, LF, CR — notes are multi-line prose, a title is a single line. */
export const noControlCharsExceptWhitespace = (s: string): boolean => hasNoControls(s, true);

/** `s` with every control removed (TAB, LF and CR kept with `keepWhitespace`). */
export function stripControls(s: string, keepWhitespace: boolean): string {
  let out = "";
  for (let i = 0; i < s.length; i += 1) {
    if (!isControlCode(s.charCodeAt(i), keepWhitespace)) out += s[i];
  }
  return out;
}
