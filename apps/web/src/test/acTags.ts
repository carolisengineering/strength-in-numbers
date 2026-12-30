/**
 * The spec-tag scan's title reader, tag matcher and criteria reader. `src/acTags.test.ts` loads every test file as text,
 * reads its `describe` titles and checks that each spec's listed criteria are named in one.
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

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The criteria of `spec` its titles name: only a group written right after the spec ("17.14 AC3, AC4 and AC5"), letter
 * suffixes kept ("AC3a"), so "17.1 AC34 (06.2 AC14)" does not tag 17.1's AC14. The spec's number never starts inside
 * another's (`17.12 AC3` is not Spec 12's, minor 825), and a range ("AC6–AC12") tags its first criterion only.
 */
export function taggedCriteria(spec: string, titles: readonly string[]): Set<string> {
  const group = new RegExp(`(?<![\\d.])${escape(spec)} ((?:AC\\d+[a-z]?(?:\\s*(?:,|\\/|and)\\s*)?)+)`, "g");
  const tagged = new Set<string>();
  for (const title of titles) {
    for (const match of title.matchAll(group)) {
      for (const ac of match[1]!.matchAll(/AC(\d+[a-z]?)/g)) tagged.add(ac[1]!);
    }
  }
  return tagged;
}

/** A row's criteria, written "1-4, 4a, 6": numbers, letter suffixes and rising ranges. Throws on anything else. */
export function parseCriteria(text: string): string[] {
  const criteria = text.split(",").flatMap((part) => {
    const match = /^(\d+)(?:([a-z])|-(\d+))?$/.exec(part.trim());
    const first = Number(match?.[1]);
    const last = Number(match?.[3] ?? first);
    if (!match || (match[3] !== undefined && last <= first)) throw new Error(`can't read the criteria "${text}"`);
    if (match[2] !== undefined) return [`${first}${match[2]}`];
    return Array.from({ length: last - first + 1 }, (_, i) => String(first + i));
  });
  const twice = criteria.find((ac, i) => criteria.indexOf(ac) !== i);
  if (twice !== undefined) throw new Error(`"${text}" lists ${twice} twice`);
  return criteria;
}
