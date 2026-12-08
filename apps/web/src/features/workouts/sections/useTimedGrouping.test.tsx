import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SectionTimer, WorkoutDetail } from "@sin/core";
import { makeWorkoutDetail, type ExerciseSpec } from "../../../test/workoutFixtures";
import type { Regroup, RegroupOutcome } from "../useRegroup";
import type { SectionBanner } from "./useSectionActions";
import { useTimedGrouping } from "./useTimedGrouping";

const SET5: SectionTimer = { format: "set_timer", roundSeconds: 300, rounds: 5 };
const ex = (name: string, sectionIndex: number | null, supersetGroup: number | null = null): ExerciseSpec => ({ modality: "weight_reps", name, sectionIndex, supersetGroup });

function setup(detail: WorkoutDetail, outcomes: RegroupOutcome[], options: { reread?: () => Promise<boolean> } = {}) {
  let current: WorkoutDetail = detail;
  const reread = vi.fn(options.reread ?? (async () => true));
  const run = vi.fn<Regroup["run"]>(async () => outcomes.shift() ?? { status: "done" });
  const regroup: Regroup = { run, resend: vi.fn(), saving: false, isSaving: () => false, accepting: true, orphan: null, claimOrphan: () => null };
  const banners: (SectionBanner | null)[] = [];
  const structureLock = { current: false };
  const { result } = renderHook(() =>
    useTimedGrouping({ regroup, reread, readDetail: () => current, setBanner: (b) => banners.push(b), structureLock }),
  );
  return { result, run, reread, banners, structureLock, setDetail: (d: WorkoutDetail) => (current = d) };
}

const loose3 = () => makeWorkoutDetail({ sections: [{ name: "Warm-up" }, { name: "Main", timer: SET5 }], exercises: [ex("w", 0), ex("a", 1), ex("b", 1), ex("c", 1)] });

describe("10.7 AC22 / AC23 — useTimedGrouping", () => {
  it("sends each target through regroup.run with groupRange and the segment's offset", async () => {
    const d = loose3();
    const { result, run, banners } = setup(d, []);
    await act(() => result.current.couple(d.sections[1]!.id, "fill", "timer"));
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![1]).toEqual({ type: "groupRange", from: 0, to: 2 });
    expect(run.mock.calls[0]![2]).toEqual({ positionOffset: 1 });
    expect(banners).toEqual([]);
  });

  it("a refused plan shows its message as a warning", async () => {
    const d = loose3();
    const { result, banners } = setup(d, [{ status: "refused", message: "This workout has too many supersets" }]);
    await act(() => result.current.couple(d.sections[1]!.id, "fill", "timer"));
    expect(banners).toEqual([{ tone: "warning", text: "This workout has too many supersets" }]);
  });

  it.each<["timer" | "added" | "moved", string]>([
    ["timer", "Timer saved, but the exercises couldn't be grouped — try again"],
    ["added", "Exercise added, but it couldn't be grouped — try again"],
    ["moved", "Exercise moved, but it couldn't be grouped — try again"],
  ])("a failed regroup after %s raises the error banner with Try again", async (cause, text) => {
    const d = loose3();
    const { result, banners } = setup(d, [{ status: "failed", error: new Error("x"), retry: null, plainMove: false }]);
    await act(() => result.current.couple(d.sections[1]!.id, "fill", cause));
    expect(banners).toHaveLength(1);
    expect(banners[0]).toMatchObject({ tone: "error", text });
    expect(typeof banners[0]!.retry).toBe("function");
  });

  it("Try again recomputes from the current detail: already grouped sends nothing and clears the banner (Review Focus 3)", async () => {
    const d = loose3();
    const { result, run, banners, setDetail, structureLock } = setup(d, [{ status: "failed", error: new Error("x"), retry: null, plainMove: false }]);
    await act(() => result.current.couple(d.sections[1]!.id, "fill", "timer"));
    // Another device grouped them meanwhile.
    setDetail({ ...d, exercises: d.exercises.map((e) => (e.sectionId === d.sections[1]!.id ? { ...e, supersetGroup: 3 } : e)) });
    await act(async () => banners[0]!.retry!());
    expect(run).toHaveBeenCalledTimes(1);
    expect(banners.at(-1)).toBeNull();
    expect(structureLock.current).toBe(false);
  });

  it("Try again while another structure write holds the lock does nothing", async () => {
    const d = loose3();
    const { result, run, banners, structureLock } = setup(d, [{ status: "failed", error: new Error("x"), retry: null, plainMove: false }]);
    await act(() => result.current.couple(d.sections[1]!.id, "fill", "timer"));
    structureLock.current = true;
    await act(async () => banners[0]!.retry!());
    expect(run).toHaveBeenCalledTimes(1);
    expect(banners).toHaveLength(1);
  });

  it("Try again re-runs and takes the lock itself", async () => {
    const d = loose3();
    const { result, run, banners, structureLock } = setup(d, [{ status: "failed", error: new Error("x"), retry: null, plainMove: false }]);
    await act(() => result.current.couple(d.sections[1]!.id, "fill", "timer"));
    let locked = false;
    run.mockImplementationOnce(async () => {
      locked = structureLock.current;
      return { status: "done" };
    });
    await act(async () => banners[0]!.retry!());
    expect(run).toHaveBeenCalledTimes(2);
    expect(locked).toBe(true);
    expect(structureLock.current).toBe(false);
  });

  it("no detail, or nothing to group: no run, no banner", async () => {
    const d = makeWorkoutDetail({ sections: [{ name: "Main", timer: SET5 }], exercises: [ex("a", 0, 1), ex("b", 0, 1), ex("c", 0, 2), ex("d", 0, 2)] });
    const { result, run, banners } = setup(d, []);
    await act(() => result.current.couple(d.sections[0]!.id, "fill", "timer"));
    expect(run).not.toHaveBeenCalled();
    expect(banners).toEqual([]);
  });
});

describe("minor 321 — Try again re-reads the workout before it plans", () => {
  const grouped = (d: WorkoutDetail): WorkoutDetail => ({
    ...d,
    exercises: d.exercises.map((e) => (e.sectionId === d.sections[1]!.id ? { ...e, supersetGroup: 3 } : e)),
  });

  it("Try again re-reads first: another device's grouping is kept", async () => {
    const d = loose3();
    let setDetail: (d: WorkoutDetail) => void = () => {};
    // The cache still shows the loose list; only the re-read brings the other device's superset.
    const t = setup(d, [{ status: "failed", error: new Error("x"), retry: null, plainMove: false }], {
      reread: async () => {
        setDetail(grouped(d));
        return true;
      },
    });
    setDetail = t.setDetail;
    await act(() => t.result.current.couple(d.sections[1]!.id, "fill", "timer"));
    await act(async () => t.banners[0]!.retry!());
    expect(t.reread).toHaveBeenCalledTimes(1);
    expect(t.run).toHaveBeenCalledTimes(1);
    expect(t.banners.at(-1)).toBeNull();
    expect(t.structureLock.current).toBe(false);
  });

  it("a failed re-read sends nothing and raises the banner again (Review Focus 1)", async () => {
    const d = loose3();
    const { result, run, banners, structureLock } = setup(d, [{ status: "failed", error: new Error("x"), retry: null, plainMove: false }], {
      reread: async () => false,
    });
    await act(() => result.current.couple(d.sections[1]!.id, "fill", "timer"));
    await act(async () => banners[0]!.retry!());
    expect(run).toHaveBeenCalledTimes(1);
    const last = banners.at(-1)!;
    expect(last).toMatchObject({ tone: "error", text: banners[0]!.text });
    expect(typeof last.retry).toBe("function");
    expect(structureLock.current).toBe(false);
  });

  it("the re-read runs under the structure lock", async () => {
    const d = loose3();
    let locked = false;
    const lockRef = { current: { current: false } };
    const t = setup(d, [{ status: "failed", error: new Error("x"), retry: null, plainMove: false }], {
      reread: async () => {
        locked = lockRef.current.current;
        return true;
      },
    });
    lockRef.current = t.structureLock;
    await act(() => t.result.current.couple(d.sections[1]!.id, "fill", "timer"));
    await act(async () => t.banners[0]!.retry!());
    expect(locked).toBe(true);
  });
});

describe("minor 564 — Try again says it's working", () => {
  /** A re-read the test settles by hand. */
  function heldRead() {
    let settle: (ok: boolean) => void = () => {};
    const reread = () => new Promise<boolean>((resolve) => (settle = resolve));
    return { reread, settle: (ok: boolean) => settle(ok) };
  }

  it("a held re-read shows retrying and no banner; a success clears both", async () => {
    const d = loose3();
    const held = heldRead();
    const t = setup(d, [{ status: "failed", error: new Error("x"), retry: null, plainMove: false }], { reread: held.reread });
    await act(() => t.result.current.couple(d.sections[1]!.id, "fill", "timer"));
    expect(t.result.current.retrying).toBe(false);
    let done: Promise<void> = Promise.resolve();
    act(() => {
      done = Promise.resolve(t.banners[0]!.retry!());
    });
    expect(t.result.current.retrying).toBe(true);
    expect(t.banners.at(-1)).toBeNull();
    await act(async () => {
      held.settle(true);
      await done;
    });
    expect(t.result.current.retrying).toBe(false);
    expect(t.banners.at(-1)).toBeNull();
  });

  it("Review Focus 4: a failed re-read ends retrying and brings the banner back", async () => {
    const d = loose3();
    const held = heldRead();
    const t = setup(d, [{ status: "failed", error: new Error("x"), retry: null, plainMove: false }], { reread: held.reread });
    await act(() => t.result.current.couple(d.sections[1]!.id, "fill", "timer"));
    let done: Promise<void> = Promise.resolve();
    act(() => {
      done = Promise.resolve(t.banners[0]!.retry!());
    });
    expect(t.result.current.retrying).toBe(true);
    await act(async () => {
      held.settle(false);
      await done;
    });
    expect(t.result.current.retrying).toBe(false);
    expect(t.banners.at(-1)).toMatchObject({ tone: "error" });
  });
});
