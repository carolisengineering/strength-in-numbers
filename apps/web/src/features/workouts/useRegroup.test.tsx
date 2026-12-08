import { act, renderHook, waitFor } from "@testing-library/react";
import { onlineManager } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LINK_CAP_MESSAGE, type SessionSlot, type WorkoutDetail } from "@sin/core";

const tracked = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock("../../observability/track", () => ({ track: tracked.track }));

import { ApiError } from "../../api";
import { observability } from "../../test/observabilityStub";
import { deferred, fakeClient, makeQueryClient, wrapperWith } from "../../test/workoutHarness";
import { makeWorkoutDetail } from "../../test/workoutFixtures";
import { WORKOUT_KEYS, useActiveWorkout } from "./queries";
import { NO_FREE_GROUP_MESSAGE, freshSlots, useRegroup } from "./useRegroup";
import { regroupQueueFor } from "./regroupQueue";
import type { WorkoutClient } from "./workoutClient";

afterEach(() => {
  tracked.track.mockReset();
  onlineManager.setOnline(true);
});

const slots = (...groups: (number | null)[]): SessionSlot[] => groups.map((group, i) => ({ id: `we${i}`, group }));
const boom = () => new ApiError({ status: 500, type: "about:blank", title: "x", requestId: "r" });

function setup(update: WorkoutClient["updateWorkoutExercise"]) {
  const qc = makeQueryClient();
  const invalidate = vi.spyOn(qc, "invalidateQueries");
  const hook = renderHook(() => useRegroup(), { wrapper: wrapperWith(qc, fakeClient({ updateWorkoutExercise: update })) });
  return { qc, invalidate, ...hook };
}

describe("10.1 AC12 — sequential sending", () => {
  it("the next PATCH starts only after the previous resolves; one invalidate at the end", async () => {
    const gates = [deferred<unknown>(), deferred<unknown>()];
    const calls: [string, unknown][] = [];
    const update = vi.fn((id: string, body: unknown) => {
      calls.push([id, body]);
      return gates[calls.length - 1]!.promise;
    }) as unknown as WorkoutClient["updateWorkoutExercise"];
    const { result, invalidate } = setup(update);

    let outcome!: ReturnType<typeof result.current.run>;
    act(() => {
      outcome = result.current.run(slots(null, null), { type: "toggleLink", index: 0 });
    });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual(["we0", { supersetGroup: 1 }]);
    expect(result.current.saving).toBe(true);
    expect(result.current.isSaving()).toBe(true);
    gates[0]!.resolve({});
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toEqual(["we1", { supersetGroup: 1 }]);
    gates[1]!.resolve({});
    await act(async () => expect(await outcome).toEqual({ status: "done" }));
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: WORKOUT_KEYS.active });
    expect(result.current.saving).toBe(false);
  });

  it("a second run while one is in flight queues behind it: both sent, in order, one re-read (Spec 10.8)", async () => {
    const gates = [deferred<unknown>(), deferred<unknown>()];
    const calls: [string, unknown][] = [];
    const update = vi.fn((id: string, body: unknown) => {
      calls.push([id, body]);
      return gates[calls.length - 1]!.promise;
    }) as unknown as WorkoutClient["updateWorkoutExercise"];
    const { result, invalidate } = setup(update);
    let first!: ReturnType<typeof result.current.run>;
    let second!: ReturnType<typeof result.current.run>;
    act(() => {
      first = result.current.run(slots(null, null, null), { type: "move", id: "we0", direction: "down" });
      second = result.current.run([{ id: "we1", group: null }, { id: "we0", group: null }, { id: "we2", group: null }], { type: "move", id: "we0", direction: "down" });
    });
    await waitFor(() => expect(calls).toHaveLength(1));
    gates[0]!.resolve({});
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls).toEqual([
      ["we0", { position: 1 }],
      ["we0", { position: 2 }],
    ]);
    expect(invalidate).not.toHaveBeenCalled();
    gates[1]!.resolve({});
    await act(async () => {
      expect(await first).toEqual({ status: "done" });
      expect(await second).toEqual({ status: "done" });
    });
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("an empty plan sends nothing and refetches nothing", async () => {
    const update = vi.fn() as unknown as WorkoutClient["updateWorkoutExercise"];
    const { result, invalidate } = setup(update);
    await act(async () => expect(await result.current.run(slots(null), { type: "toggleLink", index: 0 })).toEqual({ status: "done" }));
    expect(update).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("a move tracks exercise_moved once, however many PATCHes it takes; a toggle tracks nothing", async () => {
    const update = vi.fn(async () => ({})) as unknown as WorkoutClient["updateWorkoutExercise"];
    const { result } = setup(update);
    await act(async () => void (await result.current.run(slots(6, 6, null), { type: "move", id: "we1", direction: "down" })));
    expect(update).toHaveBeenCalledTimes(3);
    expect(tracked.track.mock.calls).toEqual([["exercise_moved", { direction: "down" }]]);
    await act(async () => void (await result.current.run(slots(null, null), { type: "toggleLink", index: 0 })));
    expect(tracked.track).toHaveBeenCalledTimes(1);
  });
});

describe("10.1 AC13, minor 837 — the first failure stops the plan", () => {
  it("stops after the failed PATCH, refetches once, reports a multi-patch failure", async () => {
    let n = 0;
    const update = vi.fn(async () => {
      n += 1;
      if (n === 2) throw boom();
      return {};
    }) as unknown as WorkoutClient["updateWorkoutExercise"];
    const { result, invalidate } = setup(update);
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.run(slots(1, 1, 1, 1, 1, 1, 1, 1), { type: "toggleLink", index: 3 });
    });
    expect(update).toHaveBeenCalledTimes(2);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ status: "failed", retry: null, plainMove: false });
    expect(tracked.track).not.toHaveBeenCalled();
  });

  it("Review Focus 3: a superset member's Move out of its superset (three PATCHes) is not a plain move", async () => {
    const update = vi.fn(async () => {
      throw boom();
    }) as unknown as WorkoutClient["updateWorkoutExercise"];
    const { result } = setup(update);
    await act(async () =>
      expect(await result.current.run(slots(1, 1, null), { type: "move", id: "we1", direction: "down" })).toMatchObject({
        status: "failed",
        retry: null,
        plainMove: false,
      }),
    );
  });
  it("a one-position-PATCH move failure carries that patch to re-send (06.1's Try again applies, R1)", async () => {
    const update = vi.fn(async () => {
      throw boom();
    }) as unknown as WorkoutClient["updateWorkoutExercise"];
    const { result } = setup(update);
    await act(async () =>
      expect(await result.current.run(slots(null, null), { type: "move", id: "we1", direction: "up" })).toMatchObject({ status: "failed", retry: { id: "we1", position: 0 } }),
    );
  });
});

describe("10.1 AC15 — refusals are surfaced, not sent", () => {
  it("cap and no-free-group return their message and send nothing", async () => {
    const update = vi.fn() as unknown as WorkoutClient["updateWorkoutExercise"];
    const { result } = setup(update);
    await act(async () =>
      expect(await result.current.run(slots(1, 1, 1, 1, 2, 2, 2, 2, 2), { type: "toggleLink", index: 3 })).toEqual({ status: "refused", message: LINK_CAP_MESSAGE }),
    );
    const strays = Array.from({ length: 99 }, (_, i) => ({ id: `x${i}`, group: i + 1 }));
    await act(async () =>
      expect(await result.current.run(strays, { type: "toggleLink", index: 0 })).toEqual({ status: "refused", message: NO_FREE_GROUP_MESSAGE }),
    );
    expect(NO_FREE_GROUP_MESSAGE).toBe("This workout has too many supersets");
    expect(update).not.toHaveBeenCalled();
  });
});

describe("18.0 AC11 — regroup options", () => {
  it("refresh re-reads the given key; client gets the PATCHes; onDone replaces the live exercise_moved", async () => {
    const qc = makeQueryClient();
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const live = fakeClient();
    const edit = fakeClient({ updateWorkoutExercise: vi.fn(async () => ({}) as never) });
    const onDone = vi.fn();
    const { result } = renderHook(() => useRegroup({ refresh: WORKOUT_KEYS.detail("w"), client: edit, onDone }), { wrapper: wrapperWith(qc, live) });
    let outcome!: Awaited<ReturnType<typeof result.current.run>>;
    await act(async () => {
      outcome = await result.current.run(slots(null, null), { type: "move", id: "we0", direction: "down" });
    });
    expect(outcome).toEqual({ status: "done" });
    expect(edit.updateWorkoutExercise).toHaveBeenCalledWith("we0", { position: 1 }, { signal: expect.any(AbortSignal) });
    expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([WORKOUT_KEYS.detail("w")]);
    expect(onDone).toHaveBeenCalledWith({ type: "move", id: "we0", direction: "down" });
    expect(tracked.track).not.toHaveBeenCalled();
  });
});

describe("#448 — a throw in one saved change's step doesn't skip the next", () => {
  /** Two moves that save in one batch: the first PATCH is held until both changes are queued. */
  async function twoSavedMoves(options: Parameters<typeof useRegroup>[0]) {
    const qc = makeQueryClient();
    const gate = deferred<unknown>();
    let calls = 0;
    const update = vi.fn(() => (calls++ === 0 ? gate.promise : Promise.resolve({}))) as unknown as WorkoutClient["updateWorkoutExercise"];
    const client = fakeClient({ updateWorkoutExercise: update });
    const { result } = renderHook(() => useRegroup({ ...options, client }), { wrapper: wrapperWith(qc, client) });
    const first = { type: "move", id: "we0", direction: "down" } as const;
    const second = { type: "move", id: "we1", direction: "down" } as const;
    let outcomes!: Promise<unknown[]>;
    act(() => {
      outcomes = Promise.all([result.current.run(slots(null, null, null), first), result.current.run(slots(null, null, null), second)]);
    });
    await act(async () => {
      gate.resolve({});
      await outcomes;
    });
    return { outcomes: await outcomes, first, second };
  }

  it("the edit screen's onDone throws on the first change: the second still runs, and the throw is reported once", async () => {
    const thrown = new Error("step");
    const seen: unknown[] = [];
    const onDone = vi.fn((op: unknown) => {
      if (seen.length === 0) {
        seen.push("threw");
        throw thrown;
      }
      seen.push(op);
    });
    const { outcomes, first, second } = await twoSavedMoves({ refresh: WORKOUT_KEYS.detail("w"), onDone });
    expect(outcomes).toEqual([{ status: "done" }, { status: "done" }]);
    expect(onDone.mock.calls.map(([op]) => op)).toEqual([first, second]);
    expect(observability.reportError).toHaveBeenCalledTimes(1);
    expect(observability.reportError).toHaveBeenCalledWith(thrown, { source: "workouts", op: "regroup" });
  });

  it("the live screen's exercise_moved throws once: the second move is still tracked, and the throw is reported", async () => {
    const thrown = new Error("track");
    tracked.track.mockImplementationOnce(() => {
      throw thrown;
    });
    const { outcomes } = await twoSavedMoves({});
    expect(outcomes).toEqual([{ status: "done" }, { status: "done" }]);
    expect(tracked.track).toHaveBeenCalledTimes(2);
    expect(observability.reportError).toHaveBeenCalledWith(thrown, { source: "workouts", op: "regroup" });
  });
});

describe("minor 539 — a regroup waits for its re-read to land", () => {
  it("asks again when its re-read is canceled, up to three times", async () => {
    const qc = makeQueryClient();
    const detail = makeWorkoutDetail({ exercises: [{ modality: "weight_reps" }, { modality: "weight_reps" }] });
    const client = fakeClient({ getActive: () => Promise.resolve(detail), updateWorkoutExercise: (async () => ({})) as unknown as WorkoutClient["updateWorkoutExercise"] });
    const { result } = renderHook(() => ({ active: useActiveWorkout(), regroup: useRegroup() }), { wrapper: wrapperWith(qc, client) });
    await waitFor(() => expect(result.current.active.isSuccess).toBe(true));
    const reread = vi.spyOn(qc, "invalidateQueries").mockResolvedValue(undefined);
    await act(async () => expect(await result.current.regroup.run(slots(null, null), { type: "toggleLink", index: 0 })).toEqual({ status: "done" }));
    expect(reread.mock.calls.filter(([f]) => JSON.stringify(f?.queryKey) === JSON.stringify(WORKOUT_KEYS.active))).toHaveLength(3);
  });
});

/** A cached active workout of plain exercises, and the slots a screen would pass for it. */
function seeded(count: number) {
  const qc = makeQueryClient();
  const detail = makeWorkoutDetail({ exercises: Array.from({ length: count }, () => ({ modality: "weight_reps" as const })) });
  qc.setQueryData(WORKOUT_KEYS.active, detail);
  const order = (): string[] => qc.getQueryData<WorkoutDetail>(WORKOUT_KEYS.active)!.exercises.map((e) => e.id);
  const cachedSlots = (): SessionSlot[] => qc.getQueryData<WorkoutDetail>(WORKOUT_KEYS.active)!.exercises.map((e) => ({ id: e.id, group: e.supersetGroup }));
  return { qc, ids: detail.exercises.map((e) => e.id), order, cachedSlots, workoutId: detail.id };
}

describe("10.8 AC1 — the cache is redrawn before the PATCH is sent", () => {
  it("the cached workout has the new order while the PATCH is still held", async () => {
    const { qc, ids, order, cachedSlots } = seeded(3);
    const gate = deferred<unknown>();
    const update = vi.fn(() => gate.promise) as unknown as WorkoutClient["updateWorkoutExercise"];
    const { result } = renderHook(() => useRegroup(), { wrapper: wrapperWith(qc, fakeClient({ updateWorkoutExercise: update })) });
    let outcome!: ReturnType<typeof result.current.run>;
    act(() => {
      outcome = result.current.run(cachedSlots(), { type: "move", id: ids[1]!, direction: "down" });
    });
    expect(order()).toEqual([ids[0], ids[2], ids[1]]);
    expect(update).toHaveBeenCalledTimes(1);
    gate.resolve({});
    await act(async () => expect(await outcome).toEqual({ status: "done" }));
  });
});

describe("10.8 AC6 — offline: no redraw, nothing sent", () => {
  it("resolves offline with the cache and the requests untouched", async () => {
    const { qc, ids, order, cachedSlots } = seeded(2);
    const update = vi.fn() as unknown as WorkoutClient["updateWorkoutExercise"];
    const { result } = renderHook(() => useRegroup(), { wrapper: wrapperWith(qc, fakeClient({ updateWorkoutExercise: update })) });
    onlineManager.setOnline(false);
    await act(async () => expect(await result.current.run(cachedSlots(), { type: "move", id: ids[0]!, direction: "down" })).toEqual({ status: "offline" }));
    expect(order()).toEqual(ids);
    expect(update).not.toHaveBeenCalled();
    expect(result.current.saving).toBe(false);
    await act(async () => expect(await result.current.resend({ id: ids[0]!, position: 1 }, { type: "move", id: ids[0]!, direction: "down" })).toEqual({ status: "offline" }));
    expect(update).not.toHaveBeenCalled();
  });
});

describe("10.8 AC12 — saved changes count when a later one fails", () => {
  /** Two moves queued together; the second one's PATCH fails. */
  async function twoMovesSecondFails(options: Parameters<typeof useRegroup>[0]) {
    const { qc, ids, cachedSlots } = seeded(3);
    let n = 0;
    const update = vi.fn(async () => {
      n += 1;
      if (n === 2) throw boom();
      return {};
    }) as unknown as WorkoutClient["updateWorkoutExercise"];
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const { result } = renderHook(() => useRegroup(options), { wrapper: wrapperWith(qc, fakeClient({ updateWorkoutExercise: update })) });
    let outcomes!: unknown[];
    await act(async () => {
      const first = result.current.run(cachedSlots(), { type: "move", id: ids[0]!, direction: "down" });
      const second = result.current.run(cachedSlots(), { type: "move", id: ids[0]!, direction: "down" });
      outcomes = await Promise.all([first, second]);
    });
    return { outcomes, invalidate, update };
  }

  it("the first move's exercise_moved is tracked once; the second reports the failure", async () => {
    const { outcomes, update } = await twoMovesSecondFails({});
    expect(update).toHaveBeenCalledTimes(2);
    expect(outcomes[0]).toEqual({ status: "done" });
    expect(outcomes[1]).toMatchObject({ status: "failed" });
    expect(tracked.track.mock.calls).toEqual([["exercise_moved", { direction: "down" }]]);
  });

  it("onDone is called once, with the first op, after the re-read", async () => {
    const onDone = vi.fn();
    const { invalidate } = await twoMovesSecondFails({ onDone });
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ type: "move" }));
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(onDone.mock.invocationCallOrder[0]!).toBeGreaterThan(invalidate.mock.invocationCallOrder[0]!);
    expect(tracked.track).not.toHaveBeenCalled();
  });

  it("minor 837: a plain move with a tap queued behind it fails with no retry and plainMove true", async () => {
    const { qc, ids, cachedSlots } = seeded(4);
    const update = vi.fn(async () => {
      throw boom();
    }) as unknown as WorkoutClient["updateWorkoutExercise"];
    const { result } = renderHook(() => useRegroup(), { wrapper: wrapperWith(qc, fakeClient({ updateWorkoutExercise: update })) });
    let outcomes!: unknown[];
    await act(async () => {
      const first = result.current.run(cachedSlots(), { type: "move", id: ids[0]!, direction: "down" });
      const second = result.current.run(cachedSlots(), { type: "move", id: ids[0]!, direction: "down" });
      outcomes = await Promise.all([first, second]);
    });
    expect(outcomes[0]).toMatchObject({ status: "failed", retry: null, plainMove: true });
    expect(outcomes[1]).toEqual({ status: "dropped" });
    expect(update).toHaveBeenCalledTimes(1);
  });
});

describe("10.8 AC4 — a failed change whose re-read can't land is still taken back", () => {
  it("the cache returns to the order before the failed change, keeping the change that saved", async () => {
    const { qc, ids, order, cachedSlots } = seeded(3);
    let n = 0;
    const update = vi.fn(async () => {
      n += 1;
      if (n === 2) throw boom();
      return {};
    }) as unknown as WorkoutClient["updateWorkoutExercise"];
    const { result } = renderHook(() => useRegroup(), { wrapper: wrapperWith(qc, fakeClient({ updateWorkoutExercise: update })) });
    await act(async () => {
      const first = result.current.run(cachedSlots(), { type: "move", id: ids[0]!, direction: "down" });
      const second = result.current.run(cachedSlots(), { type: "move", id: ids[0]!, direction: "down" });
      expect(order()).toEqual([ids[1], ids[2], ids[0]]);
      await Promise.all([first, second]);
    });
    // Nothing observes the workout here, so the re-read never lands: the rollback alone decides the order.
    expect(order()).toEqual([ids[1], ids[0], ids[2]]);
  });
});

describe("10.8 AC3 — a tap plans from the cached workout (final review M1)", () => {
  it("freshSlots re-reads the same exercises' order and groups from the cache", () => {
    const { qc, ids } = seeded(4);
    const detail = qc.getQueryData<WorkoutDetail>(WORKOUT_KEYS.active)!;
    const moved: WorkoutDetail = {
      ...detail,
      exercises: [detail.exercises[0]!, { ...detail.exercises[2]!, position: 1, supersetGroup: 5 }, { ...detail.exercises[1]!, position: 2 }, detail.exercises[3]!],
    };
    const stale: SessionSlot[] = [
      { id: ids[1]!, group: null },
      { id: ids[2]!, group: null },
    ];
    expect(freshSlots(moved, stale)).toEqual([
      { id: ids[2]!, group: 5 },
      { id: ids[1]!, group: null },
    ]);
  });

  it("with no cached workout, or one that lacks an exercise, the slots are used as given", () => {
    const { qc } = seeded(2);
    const detail = qc.getQueryData<WorkoutDetail>(WORKOUT_KEYS.active)!;
    const given = slots(null, 3);
    expect(freshSlots(undefined, given)).toEqual(given);
    expect(freshSlots(null, given)).toEqual(given);
    expect(freshSlots(detail, given)).toEqual(given);
  });
});

describe("10.8 AC4 — no tap is taken between a failure and its re-read (final review M2)", () => {
  it("accepting is false while the failed queue's re-read runs, so the screens disable Move; then true again", async () => {
    const { qc, ids, cachedSlots } = seeded(2);
    const update = vi.fn(async () => {
      throw boom();
    }) as unknown as WorkoutClient["updateWorkoutExercise"];
    const reread = deferred<void>();
    vi.spyOn(qc, "invalidateQueries").mockReturnValue(reread.promise);
    const { result } = renderHook(() => useRegroup(), { wrapper: wrapperWith(qc, fakeClient({ updateWorkoutExercise: update })) });
    expect(result.current.accepting).toBe(true);
    let outcome!: ReturnType<typeof result.current.run>;
    act(() => {
      outcome = result.current.run(cachedSlots(), { type: "move", id: ids[0]!, direction: "down" });
    });
    await waitFor(() => expect(result.current.accepting).toBe(false));
    expect(result.current.saving).toBe(true);
    reread.resolve();
    await act(async () => void (await outcome));
    expect(result.current.accepting).toBe(true);
    expect(result.current.saving).toBe(false);
  });
});

describe("10.8 AC11 — a failure whose screen has gone waits for the next one (code review)", () => {
  it("the unmounted hook's run resolves dropped; a hook mounted on the same workout finds the failure and claims it once", async () => {
    const { qc, ids, cachedSlots, workoutId } = seeded(2);
    const gate = deferred<unknown>();
    const update = vi.fn(() => gate.promise) as unknown as WorkoutClient["updateWorkoutExercise"];
    const wrapper = wrapperWith(qc, fakeClient({ updateWorkoutExercise: update }));
    const gone = renderHook(() => useRegroup(), { wrapper });
    const op = { type: "move", id: ids[0]!, direction: "down" } as const;
    let outcome!: ReturnType<typeof gone.result.current.run>;
    act(() => {
      outcome = gone.result.current.run(cachedSlots(), op);
    });
    gone.unmount();

    const back = renderHook(() => useRegroup(), { wrapper });
    expect(back.result.current.saving).toBe(true);
    expect(back.result.current.orphan).toBeNull();
    const error = boom();
    gate.reject(error);
    await act(async () => expect(await outcome).toEqual({ status: "dropped" }));

    // #413: the parked failure names the workout it happened on.
    expect(back.result.current.orphan).toEqual({ error, retry: { id: ids[0]!, position: 1 }, plainMove: true, op, workoutId });
    let claimed: unknown;
    act(() => {
      claimed = back.result.current.claimOrphan(workoutId);
    });
    expect(claimed).toEqual({ error, retry: { id: ids[0]!, position: 1 }, plainMove: true, op, workoutId });
    expect(back.result.current.orphan).toBeNull();
    expect(regroupQueueFor(qc, WORKOUT_KEYS.active).parked()).toBeNull();
  });
});
