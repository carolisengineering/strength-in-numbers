import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, vi } from "vitest";

import { auth } from "../../test/authStub";
import { makeSet } from "../../test/workoutFixtures";
import { cleanupApp, startLiveSession } from "../../test/workoutHarness";

/** The workouts a11y files' shared setup (refactor 2 PR 8a split a11y.test.tsx into seven files by area). Call it at module scope. */
export function registerA11ySetup(): void {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => cleanupApp());
}

/** A live workout with a weight × reps exercise (one set logged, one incomplete) and a distance × duration one. */
export function setup() {
  return startLiveSession(auth, {
    detail: {
      exercises: [
        {
          modality: "weight_reps",
          name: "X",
          sets: [
            makeSet({ setNumber: 1, weight: 60, reps: 8 }),
            makeSet({ setNumber: 2, weight: null, weightUnit: null, reps: 8, isComplete: false }),
          ],
        },
        { modality: "distance_duration", name: "Y" },
      ],
    },
  });
}

export const HERE = dirname(fileURLToPath(import.meta.url));
// Vitest does not hand back raw CSS through import.meta.glob, so read the files like the other
// stylesheet tests do (AppShell.test.tsx). A path is relative to this folder.
export const css = new Proxy({} as Record<string, string>, {
  get: (_target, file: string) => readFileSync(join(HERE, file), "utf8"),
});
