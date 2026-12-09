import { act, renderHook } from "@testing-library/react";
import type { SessionPatch, WorkoutDetail } from "@sin/core";
import { describe, expect, it, vi } from "vitest";

import { makeExercise } from "../../test/catalogFixtures";
import { makeWorkoutDetail } from "../../test/workoutFixtures";
import type { ParkedFailure } from "./regroupQueue";
import { sectionSegments } from "./sectionSegments";
import { supersetRows } from "./supersetRows";
import { useExerciseStructure, type StructureDeps } from "./useExerciseStructure";
import type { Regroup, RegroupOutcome } from "./useRegroup";
import { useStructureLock } from "./useStructureLock";

const OFFLINE = "You're offline";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fakeRegroup(over: Partial<Regroup> = {}): Regroup {
  const regroup: Regroup = {
    run: vi.fn(async (): Promise<RegroupOutcome> => ({ status: "done" })),
    resend: vi.fn(async (): Promise<RegroupOutcome> => ({ status: "done" })),
    saving: false,
    isSaving: (): boolean => regroup.saving,
    accepting: true,
    orphan: null as ParkedFailure | null,
    claimOrphan: vi.fn((): ParkedFailure | null => null),
    ...over,
  };
  return regroup;
}

/** Three loose exercises, a, b, c, in that order. */
function workout(): WorkoutDetail {
  return makeWorkoutDetail({ exercises: [{ modality: "weight_reps", name: "A" }, { modality: "weight_reps", name: "B" }, { modality: "weight_reps", name: "C" }] });
}

function setup(over: Partial<StructureDeps> = {}, regroup = fakeRegroup(), detail = workout()) {
  const segments = sectionSegments(supersetRows(detail.exercises), detail.sections);
  const calls: string[] = [];
  const deps = {
    segments,
    headingRefs: { current: new Map<string, HTMLHeadingElement>() },
    regroup,
    moveFocus: { remember: vi.fn(() => calls.push("remember")), forget: vi.fn(() => calls.push("forget")) },
    readDetail: vi.fn(() => detail),
    offlineText: OFFLINE,
    setBanner: vi.fn(),
    handleFailure: vi.fn(async () => {}),
    add: vi.fn(async () => ({ id: "new-we", sectionId: null as string | null })),
    remove: vi.fn(async () => ({})),
    onAdded: vi.fn(() => calls.push("onAdded")),
    onRemoved: vi.fn(() => calls.push("onRemoved")),
    couple: vi.fn(async () => {
      calls.push("couple");
    }),
    setPending: vi.fn(),
    setPickerOpen: vi.fn(),
    setRemoving: vi.fn(() => calls.push("setRemoving")),
    ...over,
  };
  // Minor 914: a rerender may pass new deps (a new handleFailure), as the screen does on every render.
  const rendered = renderHook((props: { orphan: ParkedFailure | null; deps?: Partial<StructureDeps> }) => {
    regroup.orphan = props.orphan;
    const structureLock = useStructureLock(regroup.isSaving);
    return { structureLock, ...useExerciseStructure({ ...deps, ...props.deps, structureLock }) };
  }, { initialProps: { orphan: null as ParkedFailure | null } as { orphan: ParkedFailure | null; deps?: Partial<StructureDeps> } });
  return { ...rendered, deps, regroup, detail, calls };
}

const [A, B] = [0, 1];

describe("refactor 8b — useExerciseStructure: add", () => {
  it("holds the lock while it adds and releases it on success; closes the picker and shows the placeholder", async () => {
    const pending = deferred<{ id: string; sectionId: string | null }>();
    const { result, deps } = setup({ add: vi.fn(() => pending.promise) });
    const exercise = makeExercise({ name: "Bench Press" });
    let done!: Promise<void>;
    act(() => {
      done = result.current.addExercise(exercise);
    });
    expect(result.current.structureLock.current).toBe(true);
    expect(deps.setBanner).toHaveBeenCalledWith(null);
    expect(deps.setPickerOpen).toHaveBeenCalledWith(false);
    expect(deps.setPending).toHaveBeenCalledWith({ name: "Bench Press" });
    expect(deps.add).toHaveBeenCalledWith(exercise);
    await act(async () => {
      pending.resolve({ id: "new-we", sectionId: null });
      await done;
    });
    expect(deps.onAdded).toHaveBeenCalledWith({ id: "new-we", sectionId: null }, exercise);
    expect(deps.couple).not.toHaveBeenCalled();
    expect(deps.setPending).toHaveBeenLastCalledWith(null);
    expect(result.current.structureLock.current).toBe(false);
  });

  it("calls onAdded before couple, and couple only into a section", async () => {
    const { result, deps, calls } = setup({ add: vi.fn(async () => ({ id: "new-we", sectionId: "sec-1" })) });
    await act(() => result.current.addExercise(makeExercise()));
    expect(deps.couple).toHaveBeenCalledWith("sec-1", { join: "new-we" }, "added");
    expect(calls).toEqual(["onAdded", "couple"]);
  });

  it("a failed add goes to handleFailure as add-exercise, then clears pending and the lock", async () => {
    const error = new Error("nope");
    const order: string[] = [];
    const { result, deps } = setup({
      add: vi.fn(async () => {
        throw error;
      }),
      handleFailure: vi.fn(async () => {
        order.push("handleFailure");
      }),
      setPending: vi.fn((p) => order.push(p === null ? "pending null" : "pending")),
    });
    await act(() => result.current.addExercise(makeExercise()));
    expect(deps.handleFailure).toHaveBeenCalledWith("add-exercise", error);
    expect(order).toEqual(["pending", "handleFailure", "pending null"]);
    expect(deps.onAdded).not.toHaveBeenCalled();
    expect(result.current.structureLock.current).toBe(false);
  });

  it("is turned away while the lock is held, a saving regroup included", async () => {
    const regroup = fakeRegroup();
    const { result, deps } = setup({}, regroup);
    regroup.saving = true;
    await act(() => result.current.addExercise(makeExercise()));
    expect(deps.add).not.toHaveBeenCalled();
    regroup.saving = false;
    result.current.structureLock.current = true;
    await act(() => result.current.addExercise(makeExercise()));
    expect(deps.add).not.toHaveBeenCalled();
  });
});

describe("refactor 8b — useExerciseStructure: remove", () => {
  it("clears removing first, holds the lock, calls onRemoved on success and releases the lock", async () => {
    const pending = deferred<unknown>();
    const { result, deps, detail, calls } = setup({ remove: vi.fn(() => pending.promise) });
    const exercise = detail.exercises[A]!;
    let done!: Promise<void>;
    act(() => {
      done = result.current.removeExercise(exercise);
    });
    expect(calls[0]).toBe("setRemoving");
    expect(deps.setRemoving).toHaveBeenCalledWith(null);
    expect(deps.setBanner).toHaveBeenCalledWith(null);
    expect(result.current.structureLock.current).toBe(true);
    expect(deps.remove).toHaveBeenCalledWith(exercise);
    await act(async () => {
      pending.resolve({});
      await done;
    });
    expect(deps.onRemoved).toHaveBeenCalledWith(exercise);
    expect(result.current.structureLock.current).toBe(false);
  });

  it("a failed remove goes to handleFailure as remove-exercise with a retry that removes it again", async () => {
    const error = new Error("nope");
    const remove = vi.fn(async () => {
      throw error;
    });
    const { result, deps, detail } = setup({ remove });
    const exercise = detail.exercises[A]!;
    await act(() => result.current.removeExercise(exercise));
    expect(deps.handleFailure).toHaveBeenCalledWith("remove-exercise", error, expect.any(Function));
    expect(deps.onRemoved).not.toHaveBeenCalled();
    expect(result.current.structureLock.current).toBe(false);
    const retry = vi.mocked(deps.handleFailure).mock.calls[0]![2] as () => void;
    await act(async () => {
      retry();
      await Promise.resolve();
    });
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it("is turned away while the lock is held, a saving regroup included", async () => {
    const regroup = fakeRegroup();
    const { result, deps, detail } = setup({}, regroup);
    regroup.saving = true;
    await act(() => result.current.removeExercise(detail.exercises[A]!));
    expect(deps.remove).not.toHaveBeenCalled();
    expect(deps.setRemoving).not.toHaveBeenCalled();
  });
});

describe("refactor 8b — useExerciseStructure: regroup (Spec 10.8)", () => {
  it("plans a move from the cached workout with the segment's offset, and never takes the lock", async () => {
    const regroup = fakeRegroup();
    const { result, deps, detail, calls } = setup({}, regroup);
    const [a, b, c] = detail.exercises;
    await act(() => result.current.runRegroup({ type: "move", id: b!.id, direction: "up" }));
    expect(deps.readDetail).toHaveBeenCalled();
    expect(regroup.run).toHaveBeenCalledWith(
      [a!, b!, c!].map((e) => ({ id: e.id, group: e.supersetGroup })),
      { type: "move", id: b!.id, direction: "up" },
      { positionOffset: 0 },
    );
    expect(deps.setBanner).toHaveBeenCalledWith(null);
    expect(calls).toEqual(["remember"]); // `done` keeps the remembered button
    expect(result.current.structureLock.current).toBe(false);
  });

  it("is turned away only while the screen's own lock is held, not while a regroup saves", async () => {
    const regroup = fakeRegroup();
    const { result, detail } = setup({}, regroup);
    regroup.saving = true;
    await act(() => result.current.runRegroup({ type: "move", id: detail.exercises[B]!.id, direction: "up" }));
    expect(regroup.run).toHaveBeenCalledTimes(1);
    regroup.saving = false;
    result.current.structureLock.current = true;
    await act(() => result.current.runRegroup({ type: "move", id: detail.exercises[B]!.id, direction: "up" }));
    expect(regroup.run).toHaveBeenCalledTimes(1);
  });

  it("links the pair at its joint in the cached order", async () => {
    const regroup = fakeRegroup();
    const { result, detail } = setup({}, regroup);
    const [a, b] = detail.exercises;
    await act(() => result.current.runRegroup({ type: "toggleLink", upperId: a!.id, lowerId: b!.id }));
    expect(regroup.run).toHaveBeenCalledWith(expect.any(Array), { type: "toggleLink", index: 0 }, { positionOffset: 0 });
  });

  it("a toggle whose pair is no longer adjacent in the cache sends nothing", async () => {
    const regroup = fakeRegroup();
    const base = workout();
    const [a, b, c] = base.exercises;
    // The cache already holds an earlier move: a, c, b.
    const moved: WorkoutDetail = { ...base, exercises: [a!, { ...c!, position: b!.position }, { ...b!, position: c!.position }] };
    const { result, deps } = setup({ readDetail: vi.fn(() => moved) }, regroup, base);
    await act(() => result.current.runRegroup({ type: "toggleLink", upperId: a!.id, lowerId: b!.id }));
    expect(regroup.run).not.toHaveBeenCalled();
    expect(regroup.resend).not.toHaveBeenCalled();
    expect(deps.setBanner).not.toHaveBeenCalled();
  });

  it("refused sets a warning banner with the message, and forgets the remembered button", async () => {
    const regroup = fakeRegroup({ run: vi.fn(async (): Promise<RegroupOutcome> => ({ status: "refused", message: "Too many supersets" })) });
    const { result, deps, detail, calls } = setup({}, regroup);
    await act(() => result.current.runRegroup({ type: "move", id: detail.exercises[B]!.id, direction: "up" }));
    expect(deps.setBanner).toHaveBeenLastCalledWith({ tone: "warning", text: "Too many supersets" });
    expect(calls).toEqual(["remember", "forget"]);
  });

  it("offline sets the screen's offline banner with requestId null and no Try again on a first tap", async () => {
    const regroup = fakeRegroup({ run: vi.fn(async (): Promise<RegroupOutcome> => ({ status: "offline" })) });
    const { result, deps, detail, calls } = setup({}, regroup);
    await act(() => result.current.runRegroup({ type: "move", id: detail.exercises[B]!.id, direction: "up" }));
    expect(deps.setBanner).toHaveBeenLastCalledWith({ tone: "error", text: OFFLINE, requestId: null });
    expect(calls).toEqual(["remember", "forget"]);
  });

  it("offline on a resend keeps a Try again that re-sends the same patch", async () => {
    const regroup = fakeRegroup({ resend: vi.fn(async (): Promise<RegroupOutcome> => ({ status: "offline" })) });
    const { result, deps, detail } = setup({}, regroup);
    const patch: SessionPatch = { id: detail.exercises[B]!.id, position: 0 };
    const request = { type: "move" as const, id: detail.exercises[B]!.id, direction: "up" as const };
    await act(() => result.current.runRegroup(request, patch));
    expect(regroup.resend).toHaveBeenCalledWith(patch, request);
    expect(deps.setBanner).toHaveBeenLastCalledWith({ tone: "error", text: OFFLINE, requestId: null, retry: expect.any(Function) });
    const { retry } = vi.mocked(deps.setBanner).mock.calls.at(-1)![0] as { retry: () => void };
    await act(async () => {
      retry();
      await Promise.resolve();
    });
    expect(regroup.resend).toHaveBeenCalledTimes(2);
    expect(regroup.resend).toHaveBeenLastCalledWith(patch, request);
  });

  it("dropped sets nothing and forgets the remembered button", async () => {
    const regroup = fakeRegroup({ run: vi.fn(async (): Promise<RegroupOutcome> => ({ status: "dropped" })) });
    const { result, deps, detail, calls } = setup({}, regroup);
    await act(() => result.current.runRegroup({ type: "move", id: detail.exercises[B]!.id, direction: "up" }));
    expect(deps.setBanner).toHaveBeenCalledTimes(1); // only the clear at the tap
    expect(deps.setBanner).toHaveBeenCalledWith(null);
    expect(deps.handleFailure).not.toHaveBeenCalled();
    expect(calls).toEqual(["remember", "forget"]);
  });

  it("a failed lone move goes to handleFailure as move-exercise with a Try again that re-sends its patch", async () => {
    const error = new Error("nope");
    const patch: SessionPatch = { id: "x", position: 0 };
    const regroup = fakeRegroup({ run: vi.fn(async (): Promise<RegroupOutcome> => ({ status: "failed", error, retry: patch, plainMove: true })) });
    const { result, deps, detail, calls } = setup({}, regroup);
    const request = { type: "move" as const, id: detail.exercises[B]!.id, direction: "up" as const };
    await act(() => result.current.runRegroup(request));
    expect(deps.handleFailure).toHaveBeenCalledWith("move-exercise", error, expect.any(Function), { refetched: true });
    expect(calls).toEqual(["remember"]); // a failure keeps the remembered button
    const retry = vi.mocked(deps.handleFailure).mock.calls[0]![2] as () => void;
    await act(async () => {
      retry();
      await Promise.resolve();
    });
    expect(regroup.resend).toHaveBeenCalledWith(patch, request);
  });

  it("any other failure goes to handleFailure as regroup with no Try again", async () => {
    const error = new Error("nope");
    const regroup = fakeRegroup({ run: vi.fn(async (): Promise<RegroupOutcome> => ({ status: "failed", error, retry: null, plainMove: false })) });
    const { result, deps, detail } = setup({}, regroup);
    const [a, b] = detail.exercises;
    await act(() => result.current.runRegroup({ type: "toggleLink", upperId: a!.id, lowerId: b!.id }));
    expect(deps.handleFailure).toHaveBeenCalledWith("regroup", error, undefined, { refetched: true });
    expect(deps.moveFocus.remember).not.toHaveBeenCalled(); // only a move remembers its button
  });
});

describe("minor 837 — a failed plain move with taps queued behind it says the move text", () => {
  it("minor 837: run's failure with plainMove and no retry goes to handleFailure as move-exercise with no Try again", async () => {
    const error = new Error("nope");
    const regroup = fakeRegroup({ run: vi.fn(async (): Promise<RegroupOutcome> => ({ status: "failed", error, retry: null, plainMove: true })) });
    const { result, deps, detail } = setup({}, regroup);
    await act(() => result.current.runRegroup({ type: "move", id: detail.exercises[B]!.id, direction: "up" }));
    expect(deps.handleFailure).toHaveBeenCalledWith("move-exercise", error, undefined, { refetched: true });
  });

  it("minor 837: a parked plain move with no retry is claimed as move-exercise with no Try again", () => {
    const error = new Error("nope");
    const detail = workout();
    const parked: ParkedFailure = {
      error,
      retry: null,
      plainMove: true,
      op: { type: "move", id: detail.exercises[B]!.id, direction: "down" },
      workoutId: detail.id,
    };
    const { deps, rerender } = setup({}, fakeRegroup({ claimOrphan: vi.fn(() => parked) }), detail);
    rerender({ orphan: parked });
    expect(deps.handleFailure).toHaveBeenCalledWith("move-exercise", error, undefined, { refetched: true });
  });
});

describe("minor 914 — a parked failure goes to this render's handleFailure", () => {
  it("minor 914: handler B, from the render that claims it, is called once; the first render's A never", () => {
    const first = vi.fn(async () => {});
    const latest = vi.fn(async () => {});
    const error = new Error("nope");
    const patch: SessionPatch = { id: "x", position: 0 };
    const detail = workout();
    const parked: ParkedFailure = { error, retry: patch, plainMove: true, op: { type: "move", id: detail.exercises[B]!.id, direction: "down" }, workoutId: detail.id };
    const { rerender } = setup({ handleFailure: first }, fakeRegroup({ claimOrphan: vi.fn(() => parked) }), detail);
    rerender({ orphan: parked, deps: { handleFailure: latest } });
    expect(latest).toHaveBeenCalledTimes(1);
    expect(latest).toHaveBeenCalledWith("move-exercise", error, expect.any(Function), { refetched: true });
    expect(first).not.toHaveBeenCalled();
  });
});

describe("refactor 8b Review Focus 2 — a regroup failure parked by an earlier screen", () => {
  it("is claimed and shown once, through this render's handleFailure, with Try again for a lone move", async () => {
    const error = new Error("nope");
    const patch: SessionPatch = { id: "x", position: 0 };
    const detail = workout();
    const parked: ParkedFailure = { error, retry: patch, plainMove: true, op: { type: "move", id: detail.exercises[B]!.id, direction: "down" }, workoutId: detail.id };
    const regroup = fakeRegroup({ claimOrphan: vi.fn(() => parked) });
    const { deps, rerender } = setup({}, regroup, detail);
    expect(regroup.claimOrphan).not.toHaveBeenCalled();
    rerender({ orphan: parked });
    expect(regroup.claimOrphan).toHaveBeenCalledTimes(1);
    expect(deps.handleFailure).toHaveBeenCalledTimes(1);
    expect(deps.handleFailure).toHaveBeenCalledWith("move-exercise", error, expect.any(Function), { refetched: true });
    rerender({ orphan: parked });
    expect(regroup.claimOrphan).toHaveBeenCalledTimes(1);
    expect(deps.handleFailure).toHaveBeenCalledTimes(1);
    const retry = vi.mocked(deps.handleFailure).mock.calls[0]![2] as () => void;
    await act(async () => {
      retry();
      await Promise.resolve();
    });
    expect(regroup.resend).toHaveBeenCalledWith(patch, parked.op);
  });

  it("#413 — passes the workout it shows to claimOrphan", () => {
    const detail = workout();
    const parked: ParkedFailure = { error: new Error("nope"), retry: null, plainMove: false, op: { type: "toggleLink", index: 0 }, workoutId: detail.id };
    const regroup = fakeRegroup({ claimOrphan: vi.fn(() => parked) });
    const { rerender } = setup({}, regroup, detail);
    rerender({ orphan: parked });
    expect(regroup.claimOrphan).toHaveBeenCalledWith(detail.id);
  });

  it("a parked failure with no Try again is shown as regroup", () => {
    const error = new Error("nope");
    const parked: ParkedFailure = { error, retry: null, plainMove: false, op: { type: "toggleLink", index: 0 }, workoutId: null };
    const { deps, rerender } = setup({}, fakeRegroup({ claimOrphan: vi.fn(() => parked) }));
    rerender({ orphan: parked });
    expect(deps.handleFailure).toHaveBeenCalledWith("regroup", error, undefined, { refetched: true });
  });

  it("a failure parked before mount is shown on mount", () => {
    const error = new Error("nope");
    const parked: ParkedFailure = { error, retry: null, plainMove: false, op: { type: "toggleLink", index: 0 }, workoutId: null };
    const regroup = fakeRegroup({ orphan: parked, claimOrphan: vi.fn(() => parked) });
    const segments = sectionSegments(supersetRows(workout().exercises), []);
    const handleFailure = vi.fn(async () => {});
    renderHook(() => {
      const structureLock = useStructureLock(regroup.isSaving);
      return useExerciseStructure({
        segments,
        headingRefs: { current: new Map() },
        regroup,
        structureLock,
        moveFocus: { remember: vi.fn(), forget: vi.fn() },
        readDetail: () => undefined,
        offlineText: OFFLINE,
        setBanner: vi.fn(),
        handleFailure,
        add: vi.fn(),
        remove: vi.fn(),
        onAdded: vi.fn(),
        onRemoved: vi.fn(),
        couple: vi.fn(),
        setPending: vi.fn(),
        setPickerOpen: vi.fn(),
        setRemoving: vi.fn(),
      });
    });
    expect(handleFailure).toHaveBeenCalledTimes(1);
    expect(handleFailure).toHaveBeenCalledWith("regroup", error, undefined, { refetched: true });
  });
});

describe("refactor 8b — headingRefFor writes into the screen's map", () => {
  it("sets a heading on mount and deletes it on unmount", () => {
    const { result, deps } = setup();
    const node = document.createElement("h3");
    result.current.headingRefFor("we-1")(node);
    expect(deps.headingRefs.current.get("we-1")).toBe(node);
    result.current.headingRefFor("we-1")(null);
    expect(deps.headingRefs.current.has("we-1")).toBe(false);
  });
});
