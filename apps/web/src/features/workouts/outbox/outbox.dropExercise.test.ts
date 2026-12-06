import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SetEntry } from "@sin/core";
import { ApiError } from "../../../api";
import { makeSet } from "../../../test/workoutFixtures";
import { memoryStorageAdapter } from "../../../storage/storage";
import type { OutboxOp } from "./ops";
import { createOutbox, type OutboxDeps } from "./outbox";

/** BL-35: a successful Remove exercise drops that exercise's unsent writes; one already sending settles as done. */

const KEY = "30000000-0000-4000-8000-000000000001";
const KEY2 = "30000000-0000-4000-8000-000000000002";
const KEY3 = "30000000-0000-4000-8000-000000000003";
const S1 = "40000000-0000-4000-8000-000000000001";
const body = (key: string) => ({ clientGeneratedId: key, weight: 60, weightUnit: "kg" as const, reps: 8, isComplete: true });
const counter = () => {
  let i = 0;
  return () => `op-${++i}`;
};
const never = () => new Promise<never>(() => {});
const parkedRest = () => ({ createSet: vi.fn(never), updateSet: vi.fn(never), deleteSet: vi.fn(never), setExerciseNote: vi.fn(never) });
const make = (over: Partial<OutboxDeps> = {}) =>
  createOutbox({ storage: memoryStorageAdapter(), rest: parkedRest(), userId: "u1", isOnline: () => false, newId: counter(), ...over });
const failedAs = (op: OutboxOp): OutboxOp => ({ ...op, status: "failed", failure: { status: 503, type: "about:blank", requestId: null } });
const notFound = () => new ApiError({ status: 404, type: "https://strengthinnumbers.app/problems/not-found", title: "Not found", requestId: "r" });

/** A createSet that hangs until the test settles it. */
function hangingRest() {
  const pending: { resolve: (row: SetEntry) => void; reject: (e: unknown) => void }[] = [];
  const createSet = vi.fn(() => new Promise<SetEntry>((resolve, reject) => void pending.push({ resolve, reject })));
  return { rest: { createSet, updateSet: vi.fn(never), deleteSet: vi.fn(never), setExerciseNote: vi.fn(never) }, pending };
}

beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-11-28T09:00:00Z") }));
afterEach(() => {
  vi.useRealTimers();
});

describe("BL-35 — dropExercise", () => {
  it("dropExercise removes the exercise's queued and failed creates, updates, deletes and its note, and reports them once", () => {
    const onDiscarded = vi.fn();
    const outbox = make({ onDiscarded });
    const target = { workoutId: "w", workoutExerciseId: "gone" };
    outbox.enqueueCreate({ ...target, body: body(KEY) });
    outbox.enqueueUpdate({ ...target, target: { setId: S1 }, body: { reps: 9 } });
    outbox.enqueueDelete({ ...target, target: { setId: "40000000-0000-4000-8000-000000000002" } });
    outbox.enqueueNote({ ...target, body: { notes: "grip" } });
    const [create, ...rest] = outbox.getState().ops;
    outbox.__setForTests([failedAs(create!), ...rest]);

    outbox.dropExercise("gone");

    expect(outbox.getState().ops).toEqual([]);
    expect(onDiscarded).toHaveBeenCalledTimes(1);
    expect(onDiscarded.mock.calls[0]![0].map((o: OutboxOp) => o.kind)).toEqual(["create", "update", "delete", "note"]);
  });

  it("dropExercise leaves other exercises', section and finish ops alone", () => {
    const onDiscarded = vi.fn();
    const outbox = make({ onDiscarded });
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "kept", body: body(KEY) });
    outbox.enqueueRound({ workoutId: "w", sectionId: "s", round: 1, body: { seconds: 60 } });
    outbox.enqueueFinish({ workoutId: "w", body: { endedAt: "2026-11-28T09:30:00.000Z" }, meta: { startedAt: "2026-11-28T09:00:00.000Z", exerciseCount: 1, setCount: 1, endedEarly: false, unloggedPlannedSets: 0, hadPlannedDuration: false } });
    const before = outbox.getState().ops;

    outbox.dropExercise("gone");

    expect(outbox.getState().ops).toEqual(before);
    expect(onDiscarded).not.toHaveBeenCalled();
  });

  it("a sending op of a dropped exercise that answers 404 is done, not failed", async () => {
    const { rest, pending } = hangingRest();
    const onFailed = vi.fn();
    const outbox = make({ rest, isOnline: () => true, onFailed });
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "gone", body: body(KEY2) });
    const stop = outbox.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(outbox.getState().ops.map((o) => o.status)).toEqual(["sending"]);

    outbox.dropExercise("gone");
    expect(outbox.getState().ops.map((o) => o.status)).toEqual(["sending"]); // in flight: its answer settles it
    pending[0]!.reject(notFound());
    await vi.advanceTimersByTimeAsync(0);

    expect(outbox.getState().ops).toEqual([]);
    expect(onFailed).not.toHaveBeenCalled();
    stop();
  });

  it("…that answers 201 leaves through success", async () => {
    const { rest, pending } = hangingRest();
    const onFailed = vi.fn();
    const outbox = make({ rest, isOnline: () => true, onFailed });
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "gone", body: body(KEY3) });
    const stop = outbox.start();
    await vi.advanceTimersByTimeAsync(0);

    outbox.dropExercise("gone");
    pending[0]!.resolve(makeSet({ setNumber: 1, clientGeneratedId: KEY3 }));
    await vi.advanceTimersByTimeAsync(0);

    expect(outbox.getState().ops).toEqual([]);
    expect(onFailed).not.toHaveBeenCalled();
    stop();
  });
});

describe("#412 — a removed exercise is remembered for the page load", () => {
  it("a create enqueued after dropExercise, with nothing of it sending, answers 404 as done", async () => {
    const onFailed = vi.fn();
    const rest = { ...parkedRest(), createSet: vi.fn(() => Promise.reject(notFound())) };
    const outbox = make({ rest, isOnline: () => true, onFailed });
    outbox.dropExercise("gone"); // nothing of it queued or sending: the Remove landed first

    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "gone", body: body(KEY) }); // a Log tap on the card still drawn
    const stop = outbox.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(rest.createSet).toHaveBeenCalledTimes(1);
    expect(outbox.getState().ops).toEqual([]);
    expect(onFailed).not.toHaveBeenCalled();
    stop();
  });

  it("an edit of that set, queued behind its create, is done too: the create left no server id to resolve (final review)", async () => {
    const onFailed = vi.fn();
    const { rest, pending } = hangingRest();
    const outbox = make({ rest, isOnline: () => true, onFailed });
    outbox.dropExercise("gone");

    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "gone", body: body(KEY) });
    const stop = outbox.start();
    await vi.advanceTimersByTimeAsync(0); // the create is sending, so the edit can't fold into it
    outbox.enqueueUpdate({ workoutId: "w", workoutExerciseId: "gone", target: { clientGeneratedId: KEY }, body: { reps: 9 } });
    expect(outbox.getState().ops.map((o) => o.kind)).toEqual(["create", "update"]);
    pending[0]!.reject(notFound());
    await vi.advanceTimersByTimeAsync(0);

    expect(outbox.getState().ops).toEqual([]);
    expect(rest.updateSet).not.toHaveBeenCalled();
    expect(onFailed).not.toHaveBeenCalled();
    stop();
  });
});
