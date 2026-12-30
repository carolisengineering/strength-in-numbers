import { describe, expect, it } from "vitest";

import { describeTitles, parseCriteria, taggedCriteria } from "./test/acTags";

/**
 * Every behavioral criterion of the web's specs has a committed test tagged with its number: "17.4 AC3 — …" in a
 * `describe` title (the matching rule is in `test/acTags.ts`). One row per spec; a new web spec adds one. This checks
 * tags, not how well a tagged test covers its criterion: review is the check on that.
 */

const sources = import.meta.glob(["./**/*.test.ts", "./**/*.test.tsx", "!./acTags.test.ts"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const webTitles = describeTitles(Object.values(sources));

// Pure `@sin/core` rules whose tests live there. Each counts only for the row that names it, so a core test can't hide
// a tag another spec's web tests lost.
const core107 = import.meta.glob(
  ["../../../packages/core/test/supersets*.test.ts", "../../../packages/core/test/workoutText*.test.ts", "../../../packages/core/test/importPlan*.test.ts"],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>;
const core109 = import.meta.glob("../../../packages/core/test/workoutRoutine.test.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

interface Row {
  spec: string;
  /** The criteria that need a tag, as `parseCriteria` reads them; the comment above a row says why the rest don't. */
  criteria: string;
  /** Core test files whose titles also count for this spec. */
  core?: Record<string, string>;
}

const ROWS: readonly Row[] = [
  // AC26 is the CI gate (coverage thresholds) and the docs, AC27 this scan.
  { spec: "06.5", criteria: "1-25" },
  // AC28 is this scan, AC29 the seams scan (`storage/tabs.scan.test.ts`), AC30 the docs, AC31 the owner's check on real
  // browsers (the gym checklist).
  { spec: "06.6", criteria: "1-27" },
  // Phase C (AC36–AC39, the Playwright smoke under `e2e/`) widens this when it lands. AC41 is this scan.
  { spec: "06.7", criteria: "1-35" },
  // The web's criteria only: the core and API tags of Phase B are checked by review. AC5 is Phase B's gate (the owner's
  // reload and Spec 21.1's S8), AC34 this scan.
  { spec: "07.5", criteria: "1-4, 31, 35-39" },
  // AC35 is the CI gate and the diff-path check, AC36 the owner's phone check, AC37 this scan and review.
  { spec: "10.2", criteria: "1-34" },
  // AC38 is the CI gate and the diff-path check, AC39 the owner's phone check, AC40 this scan and review.
  { spec: "10.3", criteria: "1-37" },
  // AC1–AC18 are core's (`packages/core/test/acTags.10-4.test.ts`); AC38 is the CI gate and the diff-scope check, AC39
  // the screenshot harness, AC40 the owner's phone check, AC41 this scan and review.
  { spec: "10.4", criteria: "19-37" },
  // AC26 is the screenshot harness, AC27 the owner's phone check, AC28 this scan and review.
  { spec: "10.5", criteria: "1-25" },
  // AC28 is the screenshot harness, AC29 the owner's phone check, AC30 this scan and review.
  { spec: "10.6", criteria: "1-27" },
  // AC12's grouping rules (supersets.ts) and the reader (AC44–AC54) are pure core. AC63 is the screenshot harness, AC64
  // the owner's phone check, AC65 this scan and review.
  { spec: "10.7", criteria: "1-62, 66", core: core107 },
  // AC14 is the docs, AC15 this scan, AC16 the owner's phone check.
  { spec: "10.8", criteria: "1-13" },
  // AC10 is tagged only in core's test of the pure mapping. AC12 is the docs, AC13 this scan, AC14 the owner's phone
  // check.
  { spec: "10.9", criteria: "1-11", core: core109 },
  // AC7 is the docs, AC8 this scan, AC9 the owner's phone check.
  { spec: "10.10", criteria: "1-6" },
  // AC25 is the CI gate and the diff-path check, AC26 the owner's phone check, AC27 the docs and this scan.
  { spec: "12", criteria: "1-24" },
  // The web's criteria only (Phase B). AC28 (the bundle) is CI's `assert:bundle-budget`, AC29 (the dashboard) the API's
  // `ops-grafana.test.ts`, AC30 the docs, AC31 the owner's check.
  { spec: "13.2", criteria: "19-27" },
  // AC6 is a CI path check, AC8 a docs review; AC56 is this scan; AC55 and AC57–AC59 are review, CI or manual (§10).
  { spec: "17.1", criteria: "1-5, 7, 9-54" },
  // Spec 17.6 retired AC15, AC17–AC20, AC26 and AC27 (the cards, chips and "N new" became the ledger and a count of
  // lifts). AC37 is the contrast table, a CI pair check; AC38 is this scan.
  { spec: "17.2", criteria: "1-14, 16, 21-25, 28-36" },
  // The rest are harness, CI-pipeline, review or manual (§10): AC18, AC19, AC21–AC24, AC27, AC30–AC33, AC35, AC36. AC34
  // is this scan.
  { spec: "17.3", criteria: "1-17, 20, 25-26, 28-29" },
  // AC17 and AC21 are the screenshot harness, AC19 the docs, AC20 this scan, AC22 the phone check.
  { spec: "17.4", criteria: "1-16, 18" },
  // AC23 is the docs, AC24 this scan, AC25 the harness, AC26 the phone check.
  { spec: "17.5", criteria: "1-22" },
  // AC20 is the screenshot harness ("record ledger summaries", and capture 13's first-screen check), AC25 the docs, AC26
  // this scan, AC27 the phone check.
  { spec: "17.6", criteria: "1-19, 21-24" },
  // AC2 and AC22 are the screenshot harness (its "segmented widths" and "card and more" steps, whose report arrays are
  // `segments` and `cardDeclutter`; jsdom has no layout), which also measures AC16 beside its unit test. AC25 is the
  // docs, AC26 this scan, AC27 and AC28 the shots and the phone check.
  { spec: "17.7", criteria: "1, 3-21, 23-24" },
  // AC1, AC2, AC10 and AC20 are the screenshot harness's measurements (AC1 and AC10 also have source scans), AC21 the
  // docs, AC22 this scan, AC23 the captures, AC24 the phone check.
  { spec: "17.8", criteria: "3-9, 11-19" },
  // AC1 and AC2 are Phase 0 (the mockup and the decision). AC3, AC4, AC6, AC7, AC15, AC16 and AC19 are the screenshot
  // harness's (its dock rules, `dockRules.mjs`: jsdom has no layout, §10), though some also have unit tests. AC30 is the
  // docs, AC31 this scan, AC32 the screens run, AC33 the owner's phone check.
  { spec: "17.9", criteria: "5, 8-14, 17-18, 20-29" },
  // AC19 is the screenshot harness, AC20 the docs, AC21 this scan, AC22 the phone check.
  { spec: "17.10", criteria: "1-18" },
  // AC2 and AC10's box are harness measurements (`capture.mjs`'s `exercisePage`), as are Move's focus in a real browser
  // and the rows' widths (`planRows`). AC21 has no behavior: CI's `assert:css-tokens` and `roles.test.ts` prove it. AC22
  // is the docs, AC23 this scan, AC24 the screenshots, AC25 the phone check.
  { spec: "17.11", criteria: "1, 3-20" },
  // AC11 and AC12 are harness checks (`capture.mjs`'s `desktopPass`), and so are AC31's 200% text and landmarks, AC23's
  // 14 px chart text and AC28's bar at the pane's bottom. AC32 is the docs, AC33 this scan, AC34 the screenshots, AC35
  // the owner's checks.
  { spec: "17.12", criteria: "1-10, 13-30" },
  // AC4b, AC12, AC19 and AC20 are the screenshot harness, AC21 CI's token and roles checks, AC23 this scan.
  { spec: "17.13", criteria: "1-4, 4a, 5-11, 13-18" },
  // AC5 (beside its DOM-order test), AC6 and AC8–AC10 are the screenshot harness's measurements (`layoutChecks`,
  // `panelChecks`, the zoom pass), AC12 is CI's token check, AC13 the docs, AC14 this scan, AC15 the owner's phone check.
  { spec: "17.14", criteria: "1-5, 7, 11" },
  // AC47 is this scan, AC48 review, AC49 manual.
  { spec: "18.0", criteria: "1-46, 50-58" },
  // AC25 and AC35 are the screenshot harness, AC36 the CSS-token check, AC37 the whole suite, AC38 this scan, AC39 manual.
  { spec: "18.1", criteria: "1-24, 26-34, 40" },
  // AC27 and AC55 are the harness, AC28 the e2e, AC29 CI, AC30 and AC56 this scan, AC31 and AC58 manual.
  { spec: "18.2", criteria: "1-26, 32-54, 57" },
  // AC13 (the CSP) is pinned in apps/api's assert-firebase-json and web-smoke-checks tests; AC32 is this scan, AC33 the
  // owner's phone check.
  { spec: "20.0", criteria: "1-12, 14-31" },
  // AC29's tests cover step focus and structure; the harness covers the rest. AC31 is the staging rehearsal (gym
  // checklist).
  { spec: "20.1", criteria: "1-30, 32" },
  // AC21 is the harness and CI (with its structural a11y test), AC22 the live check against Hevy (gym checklist), AC30
  // the harness and the phone check.
  { spec: "20.2", criteria: "1-20, 23-29" },
];

describe("every web spec's behavioral criteria have a committed, tagged test", () => {
  it("each spec has one row", () => {
    const specs = ROWS.map((row) => row.spec);
    expect(specs.filter((spec, i) => specs.indexOf(spec) !== i)).toEqual([]);
  });

  for (const { spec, criteria, core } of ROWS) {
    it(`${spec}: every listed criterion is named in a describe title`, () => {
      if (core) expect(Object.keys(core).length, "core test files found").toBeGreaterThan(0);
      const tagged = taggedCriteria(spec, core ? [...webTitles, ...describeTitles(Object.values(core))] : webTitles);
      expect(parseCriteria(criteria).filter((ac) => !tagged.has(ac))).toEqual([]);
    });
  }
});
