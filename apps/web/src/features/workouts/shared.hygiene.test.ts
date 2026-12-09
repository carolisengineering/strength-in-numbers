import { describe, expect, it } from "vitest";
import { stripTsComments } from "../../test/sourceScan";

// Refactor PR 8: the hooks both set screens share live in the workouts root, so the edit hygiene scan (`edit/`) does
// not read them. They are held to the same anti-goal here: shared code takes its mutations, keys and clients as
// arguments and names no live machinery. 8b adds its own files to this list.
const SHARED = ["./useSetSheetForm.ts", "./useExerciseStructure.ts", "./ExerciseList.tsx", "./RemoveExerciseDialog.tsx", "./SectionResultSheet.tsx"] as const;

const sources = import.meta.glob(["./useSetSheetForm.ts", "./useExerciseStructure.ts", "./ExerciseList.tsx", "./RemoveExerciseDialog.tsx", "./SectionResultSheet.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

const LIVE_MACHINERY = /\buseOutbox\b|\buseDraftStores\b|\buseRestStores?\b|\bLogActionContext\b|\bSET_MUTATION_KEY\b|WORKOUT_KEYS\.active|\blocalStorage\b|\bsessionStorage\b|dangerouslySetInnerHTML/;

describe("refactor 8 — the shared live-and-edit modules name no live machinery", () => {
  it("read every listed file", () => {
    expect(Object.keys(sources).sort()).toEqual([...SHARED].sort());
  });

  it("no shared module names the outbox, drafts, rest store, log action, the live set key or the active key, or browser storage", () => {
    const offenders = Object.entries(sources)
      .filter(([, source]) => LIVE_MACHINERY.test(stripTsComments(source)))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });

  it("minor 917: browser storage and raw HTML are live machinery here too, as on the edit screen (18.0 AC46)", () => {
    for (const sample of ["window.localStorage.getItem(k)", "sessionStorage.setItem(k, v)", "<p dangerouslySetInnerHTML={{ __html: x }} />"]) {
      expect(sample, sample).toMatch(LIVE_MACHINERY);
    }
  });
});
