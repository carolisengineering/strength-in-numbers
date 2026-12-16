import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SetEntry } from "@sin/core";
import { ApiError } from "../../../api";
import { makeSet } from "../../../test/workoutFixtures";
import { memoryStorageAdapter } from "../../../storage/storage";
import { createWorkoutClient } from "../workoutClient";
import { createOutbox, SEND_TIMEOUT_MS, type OutboxDeps } from "./outbox";

const KEY = "30000000-0000-4000-8000-000000000001";
const S1 = "40000000-0000-4000-8000-000000000001";
const S_LATE = "40000000-0000-4000-8000-000000000009";
const body = () => ({ clientGeneratedId: KEY, weight: 60, weightUnit: "kg" as const, reps: 8, isComplete: true });
const counter = () => {
  let i = 0;
  return () => `op-${++i}`;
};

/** A createSet that hangs until released, and records the signal it was given. */
function hangingRest() {
  const signals: (AbortSignal | undefined)[] = [];
  const pending: { resolve: (row: SetEntry) => void; reject: (e: unknown) => void }[] = [];
  const createSet = vi.fn(
    (_we: string, _b: unknown, options?: { signal?: AbortSignal }) =>
      new Promise<SetEntry>((resolve, reject) => {
        signals.push(options?.signal);
        pending.push({ resolve, reject });
      }),
  );
  const never = () => new Promise<never>(() => {});
  return { rest: { createSet, updateSet: vi.fn(never), deleteSet: vi.fn(never), setExerciseNote: vi.fn(never) }, signals, pending, createSet };
}

const make = (over: Partial<OutboxDeps>) =>
  createOutbox({ storage: memoryStorageAdapter(), rest: hangingRest().rest, userId: "u1", isOnline: () => true, newId: counter(), random: () => 0.5, ...over });

beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-11-08T09:00:00Z") }));
afterEach(() => {
  vi.useRealTimers();
});

describe("06.7 AC5 — every outbox send has a deadline and an abort signal", () => {
  it("SEND_TIMEOUT_MS is 20 s", () => {
    expect(SEND_TIMEOUT_MS).toBe(20_000);
  });

  it("a hung send aborts at 20 s, the signal reached the REST client, and the op goes back to queued with the backoff", async () => {
    const h = hangingRest();
    const outbox = make({ rest: h.rest });
    outbox.start();
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body() });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.createSet).toHaveBeenCalledTimes(1);
    expect(h.signals[0]).toBeInstanceOf(AbortSignal);
    expect(h.signals[0]!.aborted).toBe(false);
    expect(outbox.getState().ops[0]).toMatchObject({ status: "sending" });

    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS - 1);
    expect(outbox.getState().ops[0]).toMatchObject({ status: "sending" });
    await vi.advanceTimersByTimeAsync(1);
    expect(h.signals[0]!.aborted).toBe(true);
    // backoffMs(1, 0.5) = 1000
    expect(outbox.getState().ops[0]).toMatchObject({ status: "queued", attempted: true, attempts: 1, nextAttemptAt: Date.now() + 1000 });
  });

  it("a hung token fetch (a promise that ignores the signal) still ends as a retryable network error, and draining is released", async () => {
    const createSet = vi.fn(() => new Promise<SetEntry>(() => {}));
    const h = hangingRest();
    const outbox = make({ rest: { ...h.rest, createSet } });
    outbox.start();
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body() });
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);
    expect(outbox.getState().ops[0]).toMatchObject({ status: "queued", attempts: 1 });
    // The backoff elapses and the next attempt goes: the drain was not left stuck behind the hung one.
    await vi.advanceTimersByTimeAsync(1000);
    expect(createSet).toHaveBeenCalledTimes(2);
  });

  it("Retry now after a hung send sends again at once", async () => {
    const h = hangingRest();
    const outbox = make({ rest: h.rest });
    outbox.start();
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body() });
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);
    expect(h.createSet).toHaveBeenCalledTimes(1);
    outbox.retryNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.createSet).toHaveBeenCalledTimes(2);
  });

  it("Review Focus 1: a reply that arrives after its deadline changes nothing: one onSynced, the retry unaffected", async () => {
    const h = hangingRest();
    const onSynced = vi.fn();
    const outbox = make({ rest: h.rest, onSynced });
    outbox.start();
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body() });
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);
    const afterDeadline = outbox.getState().ops[0];
    expect(afterDeadline).toMatchObject({ status: "queued", attempts: 1 });

    // The first request's late reply.
    h.pending[0]!.resolve(makeSet({ id: S_LATE, clientGeneratedId: KEY }));
    await vi.advanceTimersByTimeAsync(0);
    expect(onSynced).not.toHaveBeenCalled();
    expect(outbox.getState().ops).toEqual([afterDeadline]);
    expect(outbox.getState().idMap).toEqual({});

    // The retry goes and succeeds once.
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.createSet).toHaveBeenCalledTimes(2);
    h.pending[1]!.resolve(makeSet({ id: S1, clientGeneratedId: KEY }));
    await vi.advanceTimersByTimeAsync(0);
    expect(onSynced).toHaveBeenCalledTimes(1);
    expect(outbox.getState().ops).toEqual([]);
    expect(outbox.getState().idMap).toEqual({ [KEY]: { setId: S1, workoutId: "w" } });
  });

  it("a late rejection after the deadline changes nothing either", async () => {
    const h = hangingRest();
    const onFailed = vi.fn();
    const outbox = make({ rest: h.rest, onFailed });
    outbox.start();
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body() });
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);
    h.pending[0]!.reject(new ApiError({ status: 400, type: "about:blank", title: "t", requestId: "r" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(onFailed).not.toHaveBeenCalled();
    expect(outbox.getState().ops[0]).toMatchObject({ status: "queued" });
  });

  it("a reply inside the deadline clears the timer: nothing fires at 20 s", async () => {
    const h = hangingRest();
    const outbox = make({ rest: h.rest });
    outbox.start();
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body() });
    await vi.advanceTimersByTimeAsync(0);
    h.pending[0]!.resolve(makeSet({ id: S1, clientGeneratedId: KEY }));
    await vi.advanceTimersByTimeAsync(0);
    expect(outbox.getState().ops).toEqual([]);
    expect(h.signals[0]!.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("06.7 AC5 — the REST write methods forward an optional signal to api.request", () => {
  const recording = () => {
    const calls: { path: string; options: { method?: string; body?: unknown; signal?: AbortSignal } }[] = [];
    const request = vi.fn(async (path: string, options: { method?: string; body?: unknown; signal?: AbortSignal } = {}) => {
      calls.push({ path, options });
      return undefined;
    });
    const unused = vi.fn(async () => undefined);
    return { api: { request, get: unused, post: unused, patch: unused, delete: unused } as never, calls, unused };
  };

  it("each outbox method sends through request with the signal, method and body", async () => {
    const { api, calls, unused } = recording();
    const client = createWorkoutClient(api);
    const signal = new AbortController().signal;
    await client.createSet("we1", { reps: 8, isComplete: true, clientGeneratedId: "k" }, { signal });
    await client.updateSet("s1", { weight: 61 }, { signal });
    await client.deleteSet("s1", { signal });
    await client.setExerciseNote("we1", "Pause", { signal });
    await client.putRoundTime("sec1", 2, 515, { signal });
    await client.deleteRoundTime("sec1", 2, { signal });
    await client.putResult("sec1", { rounds: 5 } as never, { signal });
    await client.deleteResult("sec1", { signal });
    await client.finish("w1", { endedAt: "2026-11-08T10:00:00.000Z" }, { signal });
    await client.getById("w1", { signal });
    expect(unused).not.toHaveBeenCalled();
    expect(calls.map((c) => [c.options.method ?? "GET", c.path, c.options.signal === signal])).toEqual([
      ["POST", "/v1/workout-exercises/we1/sets", true],
      ["PATCH", "/v1/sets/s1", true],
      ["DELETE", "/v1/sets/s1", true],
      ["PATCH", "/v1/workout-exercises/we1", true],
      ["PUT", "/v1/workout-sections/sec1/round-times/2", true],
      ["DELETE", "/v1/workout-sections/sec1/round-times/2", true],
      ["PUT", "/v1/workout-sections/sec1/result", true],
      ["DELETE", "/v1/workout-sections/sec1/result", true],
      ["PATCH", "/v1/workouts/w1", true],
      ["GET", "/v1/workouts/w1", true],
    ]);
    expect(calls[0]!.options.body).toStrictEqual({ reps: 8, isComplete: true, clientGeneratedId: "k" });
    expect(calls[3]!.options.body).toStrictEqual({ notes: "Pause" });
    expect(calls[8]!.options.body).toStrictEqual({ endedAt: "2026-11-08T10:00:00.000Z" });
  });
});

describe("refactor 2 PR 7 — a reply in the same tick as the deadline", () => {
  it("loses: the deadline's timer is set before the send starts, so it fires first and the op goes back to queued", async () => {
    const createSet = vi.fn(
      () => new Promise<SetEntry>((resolve) => setTimeout(() => resolve(makeSet({ id: S1, clientGeneratedId: KEY })), SEND_TIMEOUT_MS)),
    );
    const h = hangingRest();
    const outbox = make({ rest: { ...h.rest, createSet } });
    outbox.start();
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body() });
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);
    expect(createSet).toHaveBeenCalledTimes(1);
    expect(outbox.getState().ops[0]).toMatchObject({ status: "queued", attempts: 1 });
  });
});

describe("minor 618 — Retry now during a hung send", () => {
  it("the op goes as soon as the hung send gives up, with no backoff", async () => {
    const h = hangingRest();
    const outbox = make({ rest: h.rest });
    outbox.start();
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body() });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.createSet).toHaveBeenCalledTimes(1);
    outbox.retryNow();
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);
    await vi.advanceTimersByTimeAsync(1);
    // Today it waits out backoffMs(1, 0.5) = 1000 ms first.
    expect(h.createSet).toHaveBeenCalledTimes(2);
  });

  it("it goes even offline, as Retry now does", async () => {
    let online = true;
    const h = hangingRest();
    const outbox = make({ rest: h.rest, isOnline: () => online });
    outbox.start();
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body() });
    await vi.advanceTimersByTimeAsync(0);
    online = false;
    outbox.retryNow();
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS + 1);
    expect(h.createSet).toHaveBeenCalledTimes(2);
  });

  it("Review Focus 4: the flag is spent on that send; the next ordinary retry backs off", async () => {
    const h = hangingRest();
    const outbox = make({ rest: h.rest });
    outbox.start();
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body() });
    await vi.advanceTimersByTimeAsync(0);
    outbox.retryNow();
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS + 1);
    expect(h.createSet).toHaveBeenCalledTimes(2);
    // The forced retry hangs too and gives up: backoffMs(2, 0.5) = 2000 ms before the third.
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS + 1);
    expect(h.createSet).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.createSet).toHaveBeenCalledTimes(3);
  });

  it("Review Focus 4: a Retry now whose send succeeds leaves nothing behind for a later failure", async () => {
    const h = hangingRest();
    const outbox = make({ rest: h.rest });
    outbox.start();
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body() });
    await vi.advanceTimersByTimeAsync(0);
    outbox.retryNow();
    h.pending[0]!.resolve(makeSet({ id: S1, clientGeneratedId: KEY }));
    await vi.advanceTimersByTimeAsync(0);
    expect(outbox.getState().ops).toEqual([]);
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: { ...body(), clientGeneratedId: "30000000-0000-4000-8000-000000000002" } });
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS + 1);
    expect(h.createSet).toHaveBeenCalledTimes(2);
    // That send went at 0 ms and gave up at SEND_TIMEOUT_MS: backoffMs(1, 0.5) = 1000 ms, so the next goes at 21 s.
    await vi.advanceTimersByTimeAsync(998);
    expect(h.createSet).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.createSet).toHaveBeenCalledTimes(3);
  });

  it("final review: a Retry now tapped before the server answered 429 still waits out Retry-After (Spec 05.2 AC14)", async () => {
    const h = hangingRest();
    const outbox = make({ rest: h.rest });
    outbox.start();
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body() });
    await vi.advanceTimersByTimeAsync(0);
    outbox.retryNow();
    h.pending[0]!.reject(new ApiError({ status: 429, type: "about:blank", title: "t", requestId: "r", retryAfterMs: 30_000 }));
    await vi.advanceTimersByTimeAsync(1);
    expect(h.createSet).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(h.createSet).toHaveBeenCalledTimes(2);
  });

  /** Op 1 sends by a forced drain while offline and is refused (422); `onFailed` throws once. Then op 2, online. */
  async function throwingListener({ tapRetry }: { tapRetry: boolean }) {
    let online = false;
    const h = hangingRest();
    const outbox = make({
      rest: h.rest,
      isOnline: () => online,
      onFailed: vi.fn().mockImplementationOnce(() => {
        throw new Error("listener");
      }),
    });
    outbox.start();
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body() });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.createSet).not.toHaveBeenCalled();
    const first = outbox.drain({ force: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.createSet).toHaveBeenCalledTimes(1);
    if (tapRetry) outbox.retryNow();
    h.pending[0]!.reject(new ApiError({ status: 422, type: "https://strengthinnumbers.app/problems/validation-error", title: "t", requestId: "r" }));
    await expect(first).rejects.toThrow("listener");
    online = true;
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: { ...body(), clientGeneratedId: "30000000-0000-4000-8000-000000000002" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.createSet).toHaveBeenCalledTimes(2);
    // Op 2 hangs and gives up at SEND_TIMEOUT_MS: backoffMs(1, 0.5) = 1000 ms before the third.
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS + 1);
    expect(h.createSet).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.createSet).toHaveBeenCalledTimes(3);
  }

  it("minor 707: a listener that throws during a Retry now send leaves no flag for the next op", async () => {
    await throwingListener({ tapRetry: true });
  });

  it("Review Focus 4: a throw on a send with no Retry now changes nothing for the next op", async () => {
    await throwingListener({ tapRetry: false });
  });

  it("Review Focus 4: Retry now with nothing sending sends a queued op at once (unchanged)", async () => {
    const h = hangingRest();
    const outbox = make({ rest: h.rest, isOnline: () => false });
    outbox.start();
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body() });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.createSet).not.toHaveBeenCalled();
    outbox.retryNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.createSet).toHaveBeenCalledTimes(1);
  });
});
