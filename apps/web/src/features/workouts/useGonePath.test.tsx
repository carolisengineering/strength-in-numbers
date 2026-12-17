import { onlineManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkoutDetail } from "@sin/core";

import { observability } from "../../test/observabilityStub";
import { quiet } from "../../test/quiet";
import { deferred } from "../../test/workoutHarness";
import { WORKOUT_KEYS } from "./queries";
import { useGonePath } from "./useGonePath";

// Refactor PR 12a: the BL-35 gone path, moved out of the live screen. `rereadFresh` re-reads `/active` through the
// client, so the tests fake that read with a query function on a live observer, as the screen's own read is.

const W = "w1";
const B = "w2";
const live = (id: string) => ({ id }) as WorkoutDetail;

let clients: QueryClient[] = [];
afterEach(() => {
  for (const c of clients) c.clear();
  clients = [];
  onlineManager.setOnline(true);
});

function setup(read: () => Promise<WorkoutDetail | null>) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 } } });
  clients.push(queryClient);
  const queryFn = vi.fn(read);
  const observer = new QueryObserver(queryClient, { queryKey: WORKOUT_KEYS.active, queryFn });
  observer.subscribe(() => {});
  const drafts = { clearWorkout: vi.fn() };
  const restStores = { clearWorkout: vi.fn() };
  const onGone = vi.fn();
  const hook = renderHook((props: { workoutId?: string; onGone?: typeof onGone } = {}) =>
    useGonePath({ queryClient, workoutId: props.workoutId ?? W, drafts, restStores, onGone: props.onGone ?? onGone }),
  );
  return { queryClient, queryFn, drafts, restStores, onGone, hook, gone: hook.result.current };
}

/** Until the re-read the test holds open has started. */
const readHeld = (s: ReturnType<typeof setup>) => waitFor(() => expect(s.queryClient.isFetching()).toBe(1));

const conflicts = () => observability.track.mock.calls.filter(([name]) => name === "workout_conflict");

describe("useGonePath — the live screen's BL-35 gone path", () => {
  it("a re-read without this workout leaves once, refetched, clearing drafts and the rest timer", async () => {
    let answer: WorkoutDetail | null = live(W);
    const s = setup(async () => answer);
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    answer = null;
    s.gone(W, "gone");
    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(1));
    expect(s.onGone).toHaveBeenCalledWith({ refetched: true });
    expect(s.drafts.clearWorkout).toHaveBeenCalledWith(W);
    expect(s.restStores.clearWorkout).toHaveBeenCalledWith(W);
    expect(conflicts()).toEqual([["workout_conflict", { kind: "gone" }]]);
  });

  it("two failures landing together leave once", async () => {
    let answer: WorkoutDetail | null = live(W);
    const s = setup(async () => answer);
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    answer = null;
    s.gone(W, "gone");
    s.gone(W, "gone");
    await waitFor(() => expect(s.onGone).toHaveBeenCalled());
    await quiet({ queryClient: s.queryClient });
    expect(s.onGone).toHaveBeenCalledTimes(1);
    expect(s.drafts.clearWorkout).toHaveBeenCalledTimes(1);
    expect(conflicts()).toHaveLength(1);
  });

  it("a re-read that doesn't land stays, and hands the doubt on as unconfirmed", async () => {
    const s = setup(async () => live(W));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    onlineManager.setOnline(false);
    s.gone(W, "gone");
    await waitFor(() => expect(s.onGone).toHaveBeenCalledWith({ unconfirmed: true }));
    expect(s.drafts.clearWorkout).not.toHaveBeenCalled();
    expect(s.restStores.clearWorkout).not.toHaveBeenCalled();
    expect(conflicts()).toEqual([["workout_conflict", { kind: "unchecked" }]]);
  });

  it("a re-read that still has this workout live stays and says nothing", async () => {
    const s = setup(async () => live(W));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    const reads = s.queryFn.mock.calls.length;
    s.gone(W, "gone");
    await waitFor(() => expect(conflicts()).toEqual([["workout_conflict", { kind: "stale-target" }]]));
    expect(s.queryFn.mock.calls.length).toBeGreaterThan(reads);
    expect(s.onGone).not.toHaveBeenCalled();
    expect(s.drafts.clearWorkout).not.toHaveBeenCalled();
  });

  it("a finished landing while a gone re-reads leaves once, and the late re-read says nothing", async () => {
    let release: (detail: WorkoutDetail | null) => void = () => {};
    let first = true;
    const s = setup(() => {
      if (first) {
        first = false;
        return Promise.resolve(live(W));
      }
      return new Promise((resolve) => (release = resolve));
    });
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    s.gone(W, "gone");
    s.gone(W, "finished");
    await readHeld(s);
    release(live(W)); // the re-read lands still live: without the after-re-read check it would track stale-target
    await quiet({ queryClient: s.queryClient });
    expect(s.onGone).toHaveBeenCalledTimes(1);
    expect(conflicts()).toEqual([["workout_conflict", { kind: "finished" }]]);
  });

  it("the workout handed back is remembered across renders: a later render's function does nothing", async () => {
    const s = setup(async () => live(W));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    s.gone(W, "finished");
    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(1));
    s.hook.rerender();
    s.hook.result.current(W, "finished");
    await quiet({ queryClient: s.queryClient });
    expect(s.onGone).toHaveBeenCalledTimes(1);
    expect(s.drafts.clearWorkout).toHaveBeenCalledTimes(1);
  });

  it("a caller that has already re-read leaves without a second read, refetched", async () => {
    const s = setup(async () => live(W));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    const reads = s.queryFn.mock.calls.length;
    s.gone(W, "gone", { refetched: true });
    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(1));
    expect(s.onGone).toHaveBeenCalledWith({ refetched: true });
    expect(s.queryFn.mock.calls.length).toBe(reads);
    expect(s.drafts.clearWorkout).toHaveBeenCalledWith(W);
    expect(s.restStores.clearWorkout).toHaveBeenCalledWith(W);
    expect(conflicts()).toEqual([["workout_conflict", { kind: "gone" }]]);
  });

  it("finished leaves at once, with no re-read", async () => {
    const s = setup(async () => live(W));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    const reads = s.queryFn.mock.calls.length;
    s.gone(W, "finished");
    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(1));
    expect(s.onGone).toHaveBeenCalledWith(undefined);
    expect(s.queryFn.mock.calls.length).toBe(reads);
    expect(s.drafts.clearWorkout).toHaveBeenCalledWith(W);
    expect(s.restStores.clearWorkout).toHaveBeenCalledWith(W);
    expect(conflicts()).toEqual([["workout_conflict", { kind: "finished" }]]);
  });
});

// #447: the mark that keeps two failures from leaving twice expires once a read of `/active` has settled after it
// with this workout still shown: the hand-back didn't take, so the next failure tries again.
describe("#447 — a hand-back that didn't take can be tried again", () => {
  it("a finished whose re-read fails, then a later gone call, hands back again", async () => {
    let fail = false;
    const s = setup(async () => {
      if (fail) throw new Error("read failed");
      return live(W);
    });
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    s.gone(W, "finished");
    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(1));
    fail = true;
    await s.queryClient.refetchQueries({ queryKey: WORKOUT_KEYS.active }); // the Workouts screen's re-read fails
    expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W));
    s.gone(W, "finished");
    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(2));
    expect(s.drafts.clearWorkout).toHaveBeenCalledTimes(2);
    expect(conflicts()).toEqual([
      ["workout_conflict", { kind: "finished" }],
      ["workout_conflict", { kind: "finished" }],
    ]);
  });

  it("after a read that no longer shows the workout, a later call does nothing", async () => {
    let answer: WorkoutDetail | null = live(W);
    const s = setup(async () => answer);
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    s.gone(W, "finished");
    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(1));
    answer = null;
    await s.queryClient.refetchQueries({ queryKey: WORKOUT_KEYS.active });
    s.gone(W, "finished");
    await quiet({ queryClient: s.queryClient });
    expect(s.onGone).toHaveBeenCalledTimes(1);
  });

  it("a refetch still in flight at the second call keeps the mark", async () => {
    let first = true;
    const s = setup(() => {
      if (first) {
        first = false;
        return Promise.resolve(live(W));
      }
      return new Promise<WorkoutDetail | null>(() => {});
    });
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    s.gone(W, "finished");
    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(1));
    void s.queryClient.refetchQueries({ queryKey: WORKOUT_KEYS.active });
    s.gone(W, "finished");
    await new Promise((r) => setTimeout(r, 20)); // not quiet(): the refetch is held open for good
    expect(s.onGone).toHaveBeenCalledTimes(1);
  });
});

// #436: the path runs in an async body nobody awaits, so a throw in it must be reported, never left as an unhandled
// rejection, and must not keep the screen from handing back.
describe("#436 — a throw in the gone path is reported and the hand-back still happens", () => {
  const CONTEXT = { source: "workouts", op: "gone-path" };

  it("a drafts clearWorkout that throws still clears the rest timer and hands back", async () => {
    const s = setup(async () => live(W));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    const error = new Error("drafts");
    s.drafts.clearWorkout.mockImplementation(() => {
      throw error;
    });
    s.gone(W, "finished");
    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(1));
    expect(s.restStores.clearWorkout).toHaveBeenCalledWith(W);
    expect(observability.reportError.mock.calls).toEqual([[error, CONTEXT]]);
  });

  it("a re-read that throws hands the doubt on as unconfirmed and reports it", async () => {
    const s = setup(async () => live(W));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    const error = new Error("reread");
    vi.spyOn(s.queryClient, "invalidateQueries").mockRejectedValue(error);
    s.gone(W, "gone");
    await waitFor(() => expect(s.onGone).toHaveBeenCalledWith({ unconfirmed: true }));
    expect(s.drafts.clearWorkout).not.toHaveBeenCalled();
    expect(observability.reportError.mock.calls).toEqual([[error, CONTEXT]]);
    expect(conflicts()).toEqual([["workout_conflict", { kind: "unchecked" }]]);
  });

  it("an onGone that throws is reported, not left as an unhandled rejection", async () => {
    const s = setup(async () => live(W));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    const error = new Error("onGone");
    s.onGone.mockImplementation(() => {
      throw error;
    });
    s.gone(W, "finished");
    await waitFor(() => expect(observability.reportError.mock.calls).toEqual([[error, CONTEXT]]));
    expect(s.drafts.clearWorkout).toHaveBeenCalledTimes(1);
  });

  it("an onGone that throws leaves no mark behind: the next failure tries the hand-back again", async () => {
    const s = setup(async () => live(W));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    const error = new Error("onGone");
    s.onGone.mockImplementationOnce(() => {
      throw error;
    });
    s.gone(W, "finished");
    await waitFor(() => expect(observability.reportError).toHaveBeenCalledTimes(1));
    s.gone(W, "finished"); // no read has settled since: without the fix the mark still blocks this call
    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(2));
    expect(observability.reportError.mock.calls).toEqual([[error, CONTEXT]]);
  });

  it("a track that throws on the unchecked path still hands the doubt on", async () => {
    const s = setup(async () => live(W));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    const error = new Error("track");
    observability.track.mockImplementation(() => {
      throw error;
    });
    onlineManager.setOnline(false);
    s.gone(W, "gone");
    await waitFor(() => expect(s.onGone).toHaveBeenCalledWith({ unconfirmed: true }));
    expect(observability.reportError.mock.calls).toEqual([[error, CONTEXT]]);
  });
});

// Minors 961 and 1067: a re-read that doesn't land hands its doubt on once per workout, however many failures read
// together; the Workouts screen's next landed read settles it.
describe("minors 961, 1067 — a doubt is handed on once", () => {
  it("minor 961: offline, two gone calls hand the doubt on once", async () => {
    const s = setup(async () => live(W));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    onlineManager.setOnline(false);
    s.gone(W, "gone");
    s.gone(W, "gone");
    await waitFor(() => expect(s.onGone).toHaveBeenCalled());
    await quiet({ queryClient: s.queryClient });
    expect(s.onGone.mock.calls).toEqual([[{ unconfirmed: true }]]);
    expect(conflicts()).toEqual([["workout_conflict", { kind: "unchecked" }]]);
  });

  it("minor 1067: two gone calls whose re-reads fail hand the doubt on once", async () => {
    let fail = false;
    const s = setup(async () => {
      if (fail) throw new Error("read failed");
      return live(W);
    });
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    fail = true;
    s.gone(W, "gone");
    s.gone(W, "gone");
    await waitFor(() => expect(s.onGone).toHaveBeenCalled());
    await quiet({ queryClient: s.queryClient });
    expect(s.onGone.mock.calls).toEqual([[{ unconfirmed: true }]]);
    expect(conflicts()).toEqual([["workout_conflict", { kind: "unchecked" }]]);
  });

  it("Review Focus 2: a failure after the doubt was handed on hands it on again", async () => {
    const s = setup(async () => live(W));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    onlineManager.setOnline(false);
    s.gone(W, "gone");
    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(1));
    s.gone(W, "gone");
    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(2));
    expect(s.onGone.mock.calls).toEqual([[{ unconfirmed: true }], [{ unconfirmed: true }]]);
  });
});

// Minors 1066 and 1068: a call that re-read while its workout was handed back stays quiet only if its own read landed
// or the hand-back's mark still holds; a hand-back whose read failed doesn't swallow it.
describe("minors 1066, 1068 — after another call's hand-back", () => {
  it("minor 1066: a hand-back whose read failed doesn't silence a call that was re-reading", async () => {
    let calls = 0;
    let fail = false;
    const s = setup(() => {
      calls += 1;
      if (calls === 1) return Promise.resolve(live(W));
      if (fail) return Promise.reject(new Error("read failed"));
      return new Promise<WorkoutDetail | null>(() => {}); // A's re-read never settles by itself
    });
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    s.gone(W, "gone");
    await readHeld(s);
    s.gone(W, "finished");
    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(1));
    fail = true;
    // The Workouts screen's read fails; it cancels A's held read, so A's re-read settles with this failure.
    await s.queryClient.refetchQueries({ queryKey: WORKOUT_KEYS.active });
    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(2));
    expect(s.onGone.mock.calls).toEqual([[undefined], [{ unconfirmed: true }]]);
    expect(conflicts()).toEqual([
      ["workout_conflict", { kind: "finished" }],
      ["workout_conflict", { kind: "unchecked" }],
    ]);
  });

  it("minor 1068: a re-read that fails while another call's hand-back still holds says nothing", async () => {
    const s = setup(async () => live(W));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    const reread = deferred<void>();
    vi.spyOn(s.queryClient, "invalidateQueries").mockReturnValueOnce(reread.promise);
    const error = new Error("reread");
    s.gone(W, "gone");
    s.gone(W, "finished");
    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(1));
    reread.reject(error);
    await quiet({ queryClient: s.queryClient });
    expect(s.onGone).toHaveBeenCalledTimes(1);
    expect(conflicts()).toEqual([["workout_conflict", { kind: "finished" }]]);
    expect(observability.reportError.mock.calls).toEqual([[error, { source: "workouts", op: "gone-path" }]]);
  });
});

// Minor 1069: a read that swaps workout W for B re-renders the screen with B's id; W's hand-back must not swallow
// B's gone call.
describe("minor 1069 — the counter is per workout", () => {
  it("minor 1069: another workout's hand-back doesn't silence this workout's gone call", async () => {
    // minor 979: one stable function, so W's call starts before the re-render
    let answer: WorkoutDetail | null = live(W);
    const hold = deferred<WorkoutDetail | null>();
    let holding = false;
    const s = setup(() => (holding ? hold.promise : Promise.resolve(answer)));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    holding = true;
    s.gone(W, "gone"); // W's call, its read held
    answer = live(B);
    s.hook.rerender({ workoutId: B });
    await readHeld(s);
    s.hook.result.current(B, "finished"); // B's hand-back, during W's read
    hold.resolve(null);
    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(2));
    expect(s.onGone.mock.calls).toEqual([[undefined], [{ refetched: true }]]);
    expect(s.drafts.clearWorkout.mock.calls).toEqual([[B], [W]]);
    expect(conflicts()).toEqual([
      ["workout_conflict", { kind: "finished" }],
      ["workout_conflict", { kind: "gone" }],
    ]);
  });
});

describe("minors 979, 1070 — one gone function for the screen's life", () => {
  it("minor 979: the function is the same after a re-render", () => {
    const s = setup(async () => live(W));
    const first = s.hook.result.current;
    s.hook.rerender({ workoutId: B });
    expect(s.hook.result.current).toBe(first);
  });

  it("minor 979: after a re-render with another workout and onGone, a call for that workout uses the new ones", async () => {
    const s = setup(async () => live(W));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    const later = vi.fn();
    s.hook.rerender({ workoutId: B, onGone: later });
    s.gone(B, "finished"); // the first render's reference
    await waitFor(() => expect(later).toHaveBeenCalledTimes(1));
    expect(later).toHaveBeenCalledWith(undefined);
    expect(s.onGone).not.toHaveBeenCalled();
    expect(s.drafts.clearWorkout).toHaveBeenCalledWith(B);
    expect(s.restStores.clearWorkout).toHaveBeenCalledWith(B);
  });

  it("minor 979: a call for a workout the screen no longer shows does nothing", async () => {
    const s = setup(async () => null);
    await waitFor(() => expect(s.queryFn).toHaveBeenCalled());
    const later = vi.fn();
    s.hook.rerender({ workoutId: B, onGone: later });
    const reads = s.queryFn.mock.calls.length;
    s.gone(W, "finished");
    s.gone(W, "gone");
    await quiet({ queryClient: s.queryClient });
    expect(later).not.toHaveBeenCalled();
    expect(s.onGone).not.toHaveBeenCalled();
    expect(s.drafts.clearWorkout).not.toHaveBeenCalled();
    expect(s.restStores.clearWorkout).not.toHaveBeenCalled();
    expect(conflicts()).toEqual([]);
    expect(s.queryFn.mock.calls.length).toBe(reads);
  });
});

// Minor 1132: the counts say a call handed on; one whose onGone threw didn't, so it never silences another call.
describe("minor 1132 — a call whose onGone threw doesn't silence another", () => {
  it("minor 1132: a hand-back that threw; a call re-reading meanwhile still hands back", async () => {
    const hold = deferred<WorkoutDetail | null>();
    let holding = false;
    const s = setup(() => (holding ? hold.promise : Promise.resolve(live(W))));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    holding = true;
    s.onGone.mockImplementationOnce(() => {
      throw new Error("hand-back threw");
    });
    s.gone(W, "gone"); // its re-read is held
    await readHeld(s);
    s.gone(W, "finished"); // its onGone throws
    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(1));

    hold.resolve(live(B)); // the held read lands, without W

    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(2));
    expect(s.onGone.mock.calls).toEqual([[undefined], [{ refetched: true }]]);
  });

  it("minor 1132: a doubt whose onGone threw; another call whose read failed still hands it on", async () => {
    const s = setup(async () => live(W));
    await waitFor(() => expect(s.queryClient.getQueryData(WORKOUT_KEYS.active)).toEqual(live(W)));
    const error = new Error("doubt threw");
    s.onGone.mockImplementationOnce(() => {
      throw error;
    });
    onlineManager.setOnline(false); // both re-reads fail to land
    s.gone(W, "gone");
    s.gone(W, "gone");

    await waitFor(() => expect(s.onGone).toHaveBeenCalledTimes(2));
    await quiet({ queryClient: s.queryClient });
    expect(s.onGone.mock.calls).toEqual([[{ unconfirmed: true }], [{ unconfirmed: true }]]);
    expect(observability.reportError.mock.calls).toEqual([[error, { source: "workouts", op: "gone-path" }]]);
  });
});
