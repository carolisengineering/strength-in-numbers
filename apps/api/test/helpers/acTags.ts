/**
 * The `acTags.*.test.ts` checks' one title reader and tag matcher, a copy of `apps/web/src/test/acTags.ts`'s (the API
 * can't import the web's) with an optional `.skipIf(…)` / `.runIf(…)` / `.each(…)` before the title (refactor 2 PR 8a).
 */

/** A call's arguments, its parentheses nested up to two deep (`(!shouldRunIntegration())`). */
const ARGS = String.raw`\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)`;

/**
 * A describe title in any quote. The other two quote marks may appear inside it, it may run over lines, and an escaped
 * quote of its own kind does not end it. A backslash is read only as the start of an escape.
 */
const TITLE = new RegExp(
  String.raw`describe(?:\.(?:skipIf|runIf|each)${ARGS})?\(\s*(["'\`])((?:\\[\s\S]|(?!\1)[^\\])*)\1`,
  "g",
);

/** Every `describe(` first argument's text in `sources`, in order. */
export function describeTitles(sources: Iterable<string>): string[] {
  const titles: string[] = [];
  for (const source of sources) {
    for (const match of source.matchAll(TITLE)) titles.push(match[2]!);
  }
  return titles;
}

/**
 * The criteria of `spec` its titles name, as numbers: a group written right after the spec ("19.1 AC20, AC21 and AC22"),
 * ending at a letter; the spec's number never starts inside another's (`17.12 AC3` is not Spec 12's). Numbers
 * only, where the web's keeps letter suffixes.
 */
export function taggedCriteria(spec: string, titles: readonly string[]): Set<number> {
  const name = spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const group = new RegExp(String.raw`(?<![\d.])${name} ((?:AC\d+(?:\s*(?:,|\/|and)\s*)?)+)`, "g");
  const tagged = new Set<number>();
  for (const title of titles) {
    for (const match of title.matchAll(group)) {
      for (const ac of match[1]!.matchAll(/AC(\d+)/g)) tagged.add(Number(ac[1]));
    }
  }
  return tagged;
}
