import { act, renderHook } from "@testing-library/react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { WorkoutDetail } from "@sin/core";

import type { RowSync } from "./outbox/project";
import type { CurrentExercise } from "./useCurrentExercise";
import { useFlaggedRows } from "./useFlaggedRows";

// Refactor PR 12c: the live screen's flagged and failed rows, moved out of `ActiveSession`. jsdom doesn't scroll, so
// each row is a fake element whose `scrollIntoView` records the call. The harness gives the rows of exercise `e2` their
// elements only while `e2` is current, in a layout effect, as the screen's card does when it mounts its rows: the refs
// are set before the hook's passive effects run.

const NOOP = () => {};

function set(id: string, weight: number | null, reps: number | null) {
  return { id, setType: "working", weight, reps };
}

function workoutWith(s2: { weight: number | null; reps: number | null }): WorkoutDetail {
  return {
    id: "w1",
    exercises: [
      { id: "e2", position: 1, modalitySnapshot: "weight_reps", sets: [set("s2", s2.weight, s2.reps)] },
      { id: "e1", position: 0, modalitySnapshot: "weight_reps", sets: [set("s1", 60, 5)] },
    ],
  } as unknown as WorkoutDetail;
}

const INCOMPLETE = workoutWith({ weight: null, reps: 5 });
const COMPLETE = workoutWith({ weight: 60, reps: 5 });
/** A copy that doesn't hold s2 at all: the screen before a re-read that brings it (Spec 06.4 AC3). */
const WITHOUT_S2 = { ...INCOMPLETE, exercises: INCOMPLETE.exercises.map((e) => (e.id === "e2" ? { ...e, sets: [] } : e)) } as WorkoutDetail;
/** Minor 1079: a re-read that also flags s3, a second set in e2. */
const TWO = {
  ...INCOMPLETE,
  exercises: INCOMPLETE.exercises.map((e) => (e.id === "e2" ? { ...e, sets: [...e.sets, set("s3", null, 5)] } : e)),
} as WorkoutDetail;
/** Minor 1079: a re-read where s1, complete on screen, is incomplete. */
const S1_OPEN = {
  ...INCOMPLETE,
  exercises: INCOMPLETE.exercises.map((e) => (e.id === "e1" ? { ...e, sets: [set("s1", null, 5)] } : e)),
} as WorkoutDetail;
const NO_SYNC: ReadonlyMap<string, RowSync> = new Map();
const failed = (rowId: string): ReadonlyMap<string, RowSync> => new Map([[rowId, { state: "failed", opId: "op1", status: 422 }]]);

interface Props {
  workout: WorkoutDetail;
  sync: ReadonlyMap<string, RowSync>;
  onShowFailed: () => void;
}

/** #438: `selectLands: false` keeps `currentId` (the screen fell back, or nothing changed); `drawFailedRow: false`
 * leaves the failed row's element unset; minor 1076: `drawFlagRow: false` leaves the flagged row's element unset. A
 * test flips them later through the returned object. */
interface Settings {
  selectLands: boolean;
  drawFailedRow: boolean;
  drawFlagRow: boolean;
}

function setup(initial: Partial<Props & Settings> = {}) {
  const { selectLands = true, drawFailedRow = true, drawFlagRow = true, ...props } = initial;
  const settings: Settings = { selectLands, drawFailedRow, drawFlagRow };
  const calls: string[] = [];
  const flagRow = { scrollIntoView: vi.fn(() => calls.push("scroll flagged")) } as unknown as HTMLButtonElement;
  const failedRow = { scrollIntoView: vi.fn(() => calls.push("scroll failed")) } as unknown as HTMLElement;
  const hook = renderHook(
    (props: Props) => {
      const [currentId, setCurrentId] = useState<string | null>("e1");
      // Minor 1076: every select counts as a choice, as `useCurrentExercise` counts them.
      const choices = useRef(0);
      const select = useCallback((id: string) => {
        calls.push(`select ${id}`);
        choices.current += 1;
        if (settings.selectLands) setCurrentId(id);
      }, []);
      const choiceNow = useCallback(() => choices.current, []);
      const current: CurrentExercise = { currentId, select, selectWhenAdded: NOOP, advanceFrom: NOOP, choiceNow };
      const exercises = [...props.workout.exercises].sort((a, b) => a.position - b.position);
      const rows = useFlaggedRows({ workout: props.workout, exercises, sync: props.sync, current, onShowFailed: props.onShowFailed });
      useLayoutEffect(() => {
        rows.setFirstFlaggedRef(settings.drawFlagRow && currentId === "e2" && rows.firstFlaggedId === "s2" ? flagRow : null);
        rows.setFailedRowRef(settings.drawFailedRow && currentId === rows.firstFailed?.exerciseId ? failedRow : null);
      });
      return { ...rows, currentId, select };
    },
    { initialProps: { workout: INCOMPLETE, sync: NO_SYNC, onShowFailed: NOOP, ...props } },
  );
  return { hook, calls, flagRow, failedRow, settings };
}

describe("useFlaggedRows — the live screen's flagged and failed rows", () => {
  it("flagAndScroll makes the first flagged row's exercise current, then scrolls to it once", () => {
    const { hook, calls, flagRow } = setup();

    act(() => hook.result.current.flagAndScroll(["s2"], INCOMPLETE));

    expect(hook.result.current.flaggedIds).toEqual(new Set(["s2"]));
    expect(hook.result.current.flagged).toEqual(new Set(["s2"]));
    expect(hook.result.current.firstFlaggedId).toBe("s2");
    expect(hook.result.current.currentId).toBe("e2");
    expect(calls).toEqual(["select e2", "scroll flagged"]);
    expect(flagRow.scrollIntoView).toHaveBeenCalledWith({ block: "center" });

    // A later render (a refetch, a tap) doesn't scroll again: the request was spent.
    hook.rerender({ workout: workoutWith({ weight: null, reps: 5 }), sync: NO_SYNC, onShowFailed: NOOP });
    expect(flagRow.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("flagAndScroll with no ids clears the flags and asks for no scroll", () => {
    const { hook, calls } = setup();
    act(() => hook.result.current.flagAndScroll(["s2"], INCOMPLETE));
    calls.length = 0;

    act(() => hook.result.current.flagAndScroll([], INCOMPLETE));

    expect(hook.result.current.flaggedIds.size).toBe(0);
    expect(hook.result.current.firstFlaggedId).toBeNull();
    expect(calls).toEqual([]);
  });

  it("a flag lasts only while its set is incomplete", () => {
    const { hook } = setup();
    act(() => hook.result.current.flagAndScroll(["s2"], INCOMPLETE));

    hook.rerender({ workout: COMPLETE, sync: NO_SYNC, onShowFailed: NOOP });

    expect(hook.result.current.flagged.size).toBe(0);
    expect(hook.result.current.firstFlaggedId).toBeNull();
  });

  it("firstFailed follows sync's first failed row in display order, a failed note before its exercise's sets", () => {
    const { hook } = setup();
    expect(hook.result.current.firstFailed).toBeNull();
    expect(hook.result.current.firstFailedId).toBeNull();

    hook.rerender({ workout: INCOMPLETE, sync: failed("s2"), onShowFailed: NOOP });
    expect(hook.result.current.firstFailed).toEqual({ rowId: "s2", exerciseId: "e2" });

    hook.rerender({ workout: INCOMPLETE, sync: new Map([...failed("s2"), ...failed("s1")]), onShowFailed: NOOP });
    expect(hook.result.current.firstFailedId).toBe("s1");

    hook.rerender({ workout: INCOMPLETE, sync: new Map([...failed("s2"), ...failed("e2")]), onShowFailed: NOOP });
    expect(hook.result.current.firstFailed).toEqual({ rowId: "e2", exerciseId: "e2" });
  });

  it("showFailed on another exercise ends the latest undo offer, makes that exercise current, then scrolls once", () => {
    const first = vi.fn();
    const latest = vi.fn();
    const { hook, calls, failedRow } = setup({ sync: failed("s2"), onShowFailed: first });
    // A `showFailed` from an earlier render (a closure kept by a child) still ends the offer made since.
    const earlier = hook.result.current.showFailed;
    hook.rerender({ workout: INCOMPLETE, sync: failed("s2"), onShowFailed: () => (latest(), calls.push("end undo")) });

    act(() => earlier());

    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["end undo", "select e2", "scroll failed"]);
    expect(failedRow.scrollIntoView).toHaveBeenCalledWith({ block: "center" });

    hook.rerender({ workout: INCOMPLETE, sync: failed("s2"), onShowFailed: latest });
    expect(failedRow.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("showFailed on the current exercise scrolls at once and keeps the undo offer", () => {
    const onShowFailed = vi.fn();
    const { hook, calls } = setup({ sync: failed("s1"), onShowFailed });

    act(() => hook.result.current.showFailed());

    expect(onShowFailed).not.toHaveBeenCalled();
    expect(calls).toEqual(["scroll failed"]);
  });
});

describe("#437 — a refused Finish's scroll ends once its flagged sets are fixed", () => {
  it("flagged sets fixed before the scroll, then a stale read showing one incomplete, neither select nor scroll", () => {
    // The flags land and ask for e2, but the scroll hasn't happened yet (the selection didn't land). The lifter fixes
    // s2, then a stale read brings it back incomplete.
    const { hook, calls, settings } = setup({ selectLands: false });
    act(() => hook.result.current.flagAndScroll(["s2"], INCOMPLETE));
    expect(calls).toEqual(["select e2"]);

    hook.rerender({ workout: COMPLETE, sync: NO_SYNC, onShowFailed: NOOP });
    settings.selectLands = true;
    hook.rerender({ workout: INCOMPLETE, sync: NO_SYNC, onShowFailed: NOOP });

    expect(hook.result.current.firstFlaggedId).toBe("s2"); // the marker may come back
    expect(hook.result.current.currentId).toBe("e1");
    expect(calls).toEqual(["select e2"]);
  });

  it("flags that land a render before the workout holding them still select and scroll", () => {
    // Spec 06.4 AC3: the re-read's rows can render one commit after the flags (TanStack notifies on a later tick), so
    // nothing flagged on the flags' own render doesn't end the request.
    const { hook, calls } = setup({ workout: WITHOUT_S2 });
    act(() => hook.result.current.flagAndScroll(["s2"], INCOMPLETE));
    expect(calls).toEqual([]);

    hook.rerender({ workout: INCOMPLETE, sync: NO_SYNC, onShowFailed: NOOP });

    expect(hook.result.current.currentId).toBe("e2");
    expect(calls).toEqual(["select e2", "scroll flagged"]);
  });
});

describe("#438 — Show tries its scroll once", () => {
  it("a Show whose selection doesn't land never scrolls later, when the lifter opens that exercise", () => {
    const { hook, calls, failedRow, settings } = setup({ sync: failed("s2"), selectLands: false });
    act(() => hook.result.current.showFailed());
    expect(hook.result.current.currentId).toBe("e1");

    settings.selectLands = true;
    act(() => hook.result.current.select("e2")); // the lifter's own choice, later

    expect(hook.result.current.currentId).toBe("e2");
    expect(failedRow.scrollIntoView).not.toHaveBeenCalled();
    expect(calls).toEqual(["select e2", "select e2"]);
  });

  it("a Show whose row isn't drawn yet never scrolls later, when the lifter comes back to that exercise", () => {
    const { hook, failedRow, settings } = setup({ sync: failed("s2"), drawFailedRow: false });
    act(() => hook.result.current.showFailed());
    expect(hook.result.current.currentId).toBe("e2");

    settings.drawFailedRow = true;
    act(() => hook.result.current.select("e1"));
    act(() => hook.result.current.select("e2"));

    expect(failedRow.scrollIntoView).not.toHaveBeenCalled();
  });
});

describe("#439 — flagsDrawn: the flags have been drawn", () => {
  it("false on the flags' own render when the workout doesn't hold them yet, true once it does, and still true when all are fixed", () => {
    const { hook } = setup({ workout: WITHOUT_S2 });
    act(() => hook.result.current.flagAndScroll(["s2"], INCOMPLETE));
    expect(hook.result.current.flagsDrawn).toBe(false);

    hook.rerender({ workout: INCOMPLETE, sync: NO_SYNC, onShowFailed: NOOP });
    expect(hook.result.current.flagsDrawn).toBe(true);

    hook.rerender({ workout: COMPLETE, sync: NO_SYNC, onShowFailed: NOOP });
    expect(hook.result.current.flagsDrawn).toBe(true);
  });

  it("a new flagAndScroll starts it over", () => {
    const { hook } = setup();
    act(() => hook.result.current.flagAndScroll(["s2"], INCOMPLETE));
    expect(hook.result.current.flagsDrawn).toBe(true);
    hook.rerender({ workout: WITHOUT_S2, sync: NO_SYNC, onShowFailed: NOOP });

    act(() => hook.result.current.flagAndScroll(["s2"], INCOMPLETE));

    expect(hook.result.current.flagsDrawn).toBe(false);
  });

  it("flags for sets this screen already shows fixed are drawn at once, and end the scroll request", () => {
    // The re-read read the server's copy, but this device already fixed s2 (a queued edit in the projection): the
    // banner can say All fixed, and a later stale read that brings s2 back incomplete doesn't scroll.
    const { hook, calls } = setup({ workout: COMPLETE });
    act(() => hook.result.current.flagAndScroll(["s2"], COMPLETE));
    expect(hook.result.current.flagsDrawn).toBe(true);

    hook.rerender({ workout: INCOMPLETE, sync: NO_SYNC, onShowFailed: NOOP });

    expect(hook.result.current.currentId).toBe("e1");
    expect(calls).toEqual([]);
  });
});

describe("minor 1081 — flags none of which a newer workout holds are drawn", () => {
  it("minor 1081: flags set on a workout without s2, then another workout object still without s2: drawn, and the scroll request ends", () => {
    const { hook, calls } = setup({ workout: WITHOUT_S2 });
    act(() => hook.result.current.flagAndScroll(["s2"], INCOMPLETE));
    expect(hook.result.current.flagsDrawn).toBe(false);

    hook.rerender({ workout: { ...WITHOUT_S2 } as WorkoutDetail, sync: NO_SYNC, onShowFailed: NOOP });
    expect(hook.result.current.flagsDrawn).toBe(true);

    hook.rerender({ workout: INCOMPLETE, sync: NO_SYNC, onShowFailed: NOOP });
    expect(calls).toEqual([]); // a stale read that brings s2 back doesn't scroll
    expect(hook.result.current.currentId).toBe("e1");
  });

  it("Review Focus 1: a re-render with the same workout object keeps them undrawn (the re-read's rows a commit behind)", () => {
    const { hook, calls } = setup({ workout: WITHOUT_S2 });
    act(() => hook.result.current.flagAndScroll(["s2"], INCOMPLETE));
    hook.rerender({ workout: WITHOUT_S2, sync: NO_SYNC, onShowFailed: NOOP });
    expect(hook.result.current.flagsDrawn).toBe(false);

    hook.rerender({ workout: INCOMPLETE, sync: NO_SYNC, onShowFailed: NOOP });
    expect(calls).toEqual(["select e2", "scroll flagged"]);
  });
});

describe("06.7 AC29, minors 1079, 1125 — flags are drawn once the screen shows the workout they came from", () => {
  it("minor 1079: flags {s2, s3} read from TWO while INCOMPLETE (holding s2) is on screen are not drawn, then are once TWO renders", () => {
    const { hook, calls } = setup();
    act(() => hook.result.current.flagAndScroll(["s2", "s3"], TWO));
    expect(hook.result.current.flagsDrawn).toBe(false);
    expect(hook.result.current.flagged.size).toBe(1);
    expect(calls).toEqual([]);

    hook.rerender({ workout: TWO, sync: NO_SYNC, onShowFailed: NOOP });

    expect(hook.result.current.flagsDrawn).toBe(true);
    expect(hook.result.current.flagged.size).toBe(2);
    expect(calls).toEqual(["select e2", "scroll flagged"]);
  });

  it("minor 1079: the scroll waits for the source, so it goes to the true first row", () => {
    const { hook, calls } = setup();
    act(() => hook.result.current.flagAndScroll(["s1", "s2"], S1_OPEN));
    expect(calls).toEqual([]);

    hook.rerender({ workout: S1_OPEN, sync: NO_SYNC, onShowFailed: NOOP });

    expect(hook.result.current.firstFlaggedId).toBe("s1");
    expect(hook.result.current.currentId).toBe("e1");
    expect(calls).toEqual([]); // the harness draws no element for s1
  });
});

describe("17.1 AC17, minor 1076 — a pending flagged scroll ends when the lifter picks another exercise", () => {
  it("minor 1076: the row never drew; the lifter opens e1; nothing selects or scrolls back", () => {
    const { hook, calls, flagRow, settings } = setup({ drawFlagRow: false });
    act(() => hook.result.current.flagAndScroll(["s2"], INCOMPLETE));
    expect(calls).toEqual(["select e2"]);

    settings.drawFlagRow = true;
    act(() => hook.result.current.select("e1"));
    hook.rerender({ workout: workoutWith({ weight: null, reps: 5 }), sync: NO_SYNC, onShowFailed: NOOP }); // the flags' rows change

    expect(calls).toEqual(["select e2", "select e1"]);
    expect(hook.result.current.currentId).toBe("e1");
    expect(flagRow.scrollIntoView).not.toHaveBeenCalled();
  });

  it("minor 1214: the lifter opening the flagged exercise itself keeps the request", () => {
    const { hook, calls, settings } = setup({ drawFlagRow: false });
    act(() => hook.result.current.flagAndScroll(["s2"], INCOMPLETE));

    settings.drawFlagRow = true;
    act(() => hook.result.current.select("e2"));
    hook.rerender({ workout: workoutWith({ weight: null, reps: 5 }), sync: NO_SYNC, onShowFailed: NOOP });

    expect(calls).toEqual(["select e2", "select e2", "scroll flagged"]);
  });

  it("minor 1214 (code review): before the flags are drawn, opening the exercise they point at on the old rows still ends the request", () => {
    const { hook, calls } = setup();
    // Read from S1_OPEN while INCOMPLETE is on screen: until it renders, the first flagged row looks like e2's s2.
    act(() => hook.result.current.flagAndScroll(["s1", "s2"], S1_OPEN));
    act(() => hook.result.current.select("e2"));

    hook.rerender({ workout: S1_OPEN, sync: NO_SYNC, onShowFailed: NOOP }); // the true first row is e1's s1

    expect(calls).toEqual(["select e2"]);
    expect(hook.result.current.currentId).toBe("e2");
  });

  it("Review Focus 2: a select that lands a run late still scrolls", () => {
    const { hook, calls, settings } = setup({ selectLands: false });
    act(() => hook.result.current.flagAndScroll(["s2"], INCOMPLETE));
    settings.selectLands = true;

    hook.rerender({ workout: workoutWith({ weight: null, reps: 5 }), sync: NO_SYNC, onShowFailed: NOOP });

    expect(calls).toEqual(["select e2", "select e2", "scroll flagged"]);
  });
});
