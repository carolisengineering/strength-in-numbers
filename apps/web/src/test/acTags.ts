/**
 * The `acTags.*.test.ts` scans' one title reader and tag matcher. Each scan loads every test file as text, reads its
 * `describe` titles and checks that each of its spec's criteria is named in one.
 */

/**
 * A describe title in any quote. The other two quote marks may appear inside it (minor 419), it may run over lines
 * (minor 759), and an escaped quote of its own kind does not end it. A backslash is read only as the start of an
 * escape, so a title that never closes fails at once instead of trying every split of the backslashes after it.
 */
const TITLE = /describe\(\s*(["'`])((?:\\[\s\S]|(?!\1)[^\\])*)\1/g;

/** Every `describe(` first argument's text in `sources`, in order. */
export function describeTitles(sources: Iterable<string>): string[] {
  const titles: string[] = [];
  for (const source of sources) {
    for (const match of source.matchAll(TITLE)) titles.push(match[2]!);
  }
  return titles;
}

/**
 * How a scan decides which of a title's criteria are its spec's:
 * - `strict`: only a group written right after the spec ("17.14 AC3, AC4 and AC5"), letter suffixes kept ("AC3a");
 * - `strictNumbers`: the same as numbers, the group ending at a letter ("17.1 AC3a, AC4" tags only 3);
 * - `mentions`: every `ACn` in a title that names the spec anywhere;
 * - `anchored`: every `ACn` in a title that starts with "<spec> AC".
 */
export type TagMode = "strict" | "strictNumbers" | "mentions" | "anchored";

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function taggedCriteria(spec: string, titles: readonly string[], mode: "strict"): Set<string>;
export function taggedCriteria(spec: string, titles: readonly string[], mode: "strictNumbers" | "mentions" | "anchored"): Set<number>;
export function taggedCriteria(spec: string, titles: readonly string[], mode: TagMode): Set<string> | Set<number> {
  const name = escape(spec);
  if (mode === "strict" || mode === "strictNumbers") {
    const letter = mode === "strict" ? "[a-z]?" : "";
    const group = new RegExp(`${name} ((?:AC\\d+${letter}(?:\\s*(?:,|\\/|and)\\s*)?)+)`, "g");
    const criterion = new RegExp(`AC(\\d+${letter})`, "g");
    const tagged = new Set<string>();
    for (const title of titles) {
      for (const match of title.matchAll(group)) {
        for (const ac of match[1]!.matchAll(criterion)) tagged.add(ac[1]!);
      }
    }
    return mode === "strict" ? tagged : new Set([...tagged].map(Number));
  }
  const names = mode === "mentions" ? new RegExp(`${name}(?!\\d)`) : new RegExp(`^${name} AC`);
  const tagged = new Set<number>();
  for (const title of titles) {
    if (!names.test(title)) continue;
    for (const ac of title.matchAll(/AC(\d+)/g)) tagged.add(Number(ac[1]));
  }
  return tagged;
}
