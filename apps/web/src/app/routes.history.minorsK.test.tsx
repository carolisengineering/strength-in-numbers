import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resetDesktop, setDesktop } from "../test/desktop";
import { makeSet, makeWorkoutDetail } from "../test/workoutFixtures";
import { createWorkoutFake } from "../test/workoutFake";
import { cleanupApp, prepareApp, renderApp } from "../test/workoutHarness";
import { auth } from "../test/authStub";
import { findDeleteDialog } from "../test/sessionHelpers";
import { SLOW_WAIT_MS } from "../test/slowWaits";

/**
 * Minor 805: Vitest doesn't stop a timed-out case, so its deleteFrom would go on clicking the next case's screen; it
 * stops at its next click instead.
 */
let caseRun = new AbortController();
beforeEach(() => {
  caseRun = new AbortController();
});
afterEach(() => {
  caseRun.abort();
  resetDesktop();
  cleanupApp();
});

const finished = (n: number, title: string) =>
  makeWorkoutDetail({
    id: `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    title,
    startedAt: `2026-10-${String(n).padStart(2, "0")}T18:00:00.000Z`,
    endedAt: `2026-10-${String(n).padStart(2, "0")}T19:00:00.000Z`,
    localDate: `2026-10-${String(n).padStart(2, "0")}`,
    exercises: [{ modality: "weight_reps", name: "Bench press", sets: [makeSet({ setNumber: 1, weight: 60, reps: 5 })] }],
  });
const OLDER = finished(2, "Older pull");
const NEWER = finished(5, "Newer push");

/** Minor 730, #385: each wait gets the suite's usual 5 s on a slow CI runner under coverage (minor 1253: one constant). */
const WAIT_MS = SLOW_WAIT_MS;
/** #385: a case makes five such waits (four in deleteFrom, one after Back), so its own limit covers all five plus a margin. */
const SLOW_RUNNER_LIMIT_MS = 5 * WAIT_MS + 5000;

async function deleteFrom(path: string, wide: boolean) {
  // Minor 805: this case's own signal, taken now; the next case's beforeEach replaces caseRun.
  const { signal } = caseRun;
  const live = () => {
    if (signal.aborted) throw new Error("the case ended");
  };
  if (wide) setDesktop(true);
  const fake = createWorkoutFake({ finished: [OLDER, NEWER], active: null });
  prepareApp({ auth, fake });
  // #455 (minors 846, 899): the router starts on the workout, with History below it, entered without the list's
  // FROM_HOME state (minor 654's REPLACE branch). Rendering /app/history first drew the same workout's summary at desktop widths, and its Workout menu could be
  // clicked just before the :id route replaced it with a closed one.
  const app = renderApp(path, undefined, { entries: ["/app/history"] });
  // At desktop widths the list row also says "Newer push", so wait for the summary's own menu, not the text.
  // Minor 730: this file's first test pays for the app's first render; on a slow CI runner under coverage the
  // menu's items arrived after Testing Library's default 1 s, so both waits get the suite's usual 5 s.
  const menu = await screen.findByRole("button", { name: "Workout menu" }, { timeout: WAIT_MS });
  live();
  await app.user.click(menu);
  const deleteItem = await screen.findByRole("button", { name: "Delete workout" }, { timeout: WAIT_MS });
  live();
  await app.user.click(deleteItem);
  // #385: wait for the dialog too; a synchronous read fails at once if it hasn't opened yet.
  const dialog = await findDeleteDialog();
  live();
  await app.user.click(within(dialog).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(app.router.state.location.pathname).toBe("/app/history"), { timeout: WAIT_MS });
  // Minor 1258: a case that timed out during that last wait stops here, not in its next step.
  live();
  return { ...app, live };
}

describe("minor 654 — a delete from /app/history/:id replaces its entry, so Back never lands on the deleted workout", () => {
  it.each([
    ["at desktop widths", true],
    ["on a phone", false],
  ])(
    "%s",
    async (_label, wide) => {
      const { router, live } = await deleteFrom(`/app/history/${NEWER.id}`, wide);
      expect(router.state.historyAction).toBe("REPLACE");
      live(); // minor 1258
      await router.navigate(-1);
      // minor 806: exactly History, as minor 696's tests in minorsO check
      await waitFor(() => expect(router.state.location.pathname).toBe("/app/history"), { timeout: WAIT_MS });
    },
    SLOW_RUNNER_LIMIT_MS,
  );
});
