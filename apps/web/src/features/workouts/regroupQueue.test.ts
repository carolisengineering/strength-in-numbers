import { QueryClient, onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionOp, SessionPatch } from "@sin/core";

import { ApiError } from "../../api";
import { observability } from "../../test/observabilityStub";
import { deferred } from "../../test/workoutHarness";
import {
  REGROUP_SAVE_LIMIT_MS,
  awaitRegroupIdle,
  hasRegroupQueue,
  readWhenRegroupIdle,
  regroupQueueFor,
  type ChangeResult,
  type QueueHooks,
} from "./regroupQueue";

const KEY = ["workouts", "active"] as const;
const move = (id: string): SessionOp => ({ type: "move", id, direction: "down" });
const link: SessionOp = { type: "toggleLink", index: 0 };
const at = (id: string, position: number): SessionPatch => ({ id, position });
const group = (id: string, supersetGroup: number | null): SessionPatch => ({ id, supersetGroup });

/** Lets every already-resolved promise run its continuations. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

/** A `send` whose every call waits for the test, and an `onStop` that records and waits too. */
function hooks() {
  const sends: { patch: SessionPatch; signal: AbortSignal; gate: ReturnType<typeof deferred<unknown>> }[] = [];
  const stops: { saved: readonly SessionOp[]; failed: boolean; failedChange: unknown; gate: ReturnType<typeof deferred<void>> }[] = [];
  const value: QueueHooks = {
    send: (patch, signal) => {
      const gate = deferred<unknown>();
      sends.push({ patch, signal, gate });
      return gate.promise;
    },
    onStop: (stop) => {
      const gate = deferred<void>();
      stops.push({ ...stop, gate });
      return gate.promise;
    },
  };
  return { value, sends, stops };
}

/** Records how a promise settled without awaiting it. */
function watch<T>(promise: Promise<T>): { value: T | "pending" } {
  const seen: { value: T | "pending" } = { value: "pending" };
  void promise.then((v) => {
    seen.value = v;
  });
  return seen;
}

describe("10.8 AC3 — changes send in order, one PATCH at a time", () => {
  it("each send starts only after the one before it answered; one stop; every change resolves saved after the stop", async () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    const h = hooks();
    const heard = vi.fn();
    queue.subscribe(heard);
    expect(queue.isSaving()).toBe(false);

    const first = watch(queue.enqueue({ patches: [at("a", 1)], op: move("a") }, h.value));
    expect(queue.isSaving()).toBe(true);
    expect(heard).toHaveBeenCalledTimes(1);
    const second = watch(queue.enqueue({ patches: [group("b", 1), group("c", 1)], op: link }, h.value));
    const third = watch(queue.enqueue({ patches: [at("a", 2)], op: move("a") }, h.value));

    await settle();
    expect(h.sends.map((s) => s.patch)).toEqual([at("a", 1)]);
    h.sends[0]!.gate.resolve({});
    await settle();
    expect(h.sends.map((s) => s.patch)).toEqual([at("a", 1), group("b", 1)]);
    h.sends[1]!.gate.resolve({});
    await settle();
    expect(h.sends).toHaveLength(3);
    h.sends[2]!.gate.resolve({});
    await settle();
    expect(h.sends.map((s) => s.patch)).toEqual([at("a", 1), group("b", 1), group("c", 1), at("a", 2)]);
    expect(h.stops).toHaveLength(0);
    h.sends[3]!.gate.resolve({});
    await settle();

    expect(h.stops).toHaveLength(1);
    expect(h.stops[0]).toMatchObject({ saved: [move("a"), link, move("a")], failed: false, failedChange: null });
    expect([first.value, second.value, third.value]).toEqual(["pending", "pending", "pending"]);
    expect(queue.isSaving()).toBe(true);

    h.stops[0]!.gate.resolve();
    await settle();
    const saved: ChangeResult = { status: "saved" };
    expect([first.value, second.value, third.value]).toEqual([saved, saved, saved]);
    expect(queue.isSaving()).toBe(false);
    expect(heard).toHaveBeenCalledTimes(2);
    expect(h.stops).toHaveLength(1);
  });

  it("one queue per client and key", () => {
    const client = new QueryClient();
    expect(regroupQueueFor(client, KEY)).toBe(regroupQueueFor(client, ["workouts", "active"]));
    expect(regroupQueueFor(client, ["workouts", "detail", "w"])).not.toBe(regroupQueueFor(client, KEY));
    expect(regroupQueueFor(new QueryClient(), KEY)).not.toBe(regroupQueueFor(client, KEY));
  });

  it("a change queued while the stop step runs is sent at once, and stops on its own", async () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    const h = hooks();
    const first = watch(queue.enqueue({ patches: [at("a", 1)], op: move("a") }, h.value));
    await settle();
    h.sends[0]!.gate.resolve({});
    await settle();
    expect(h.stops).toHaveLength(1);

    const second = watch(queue.enqueue({ patches: [at("a", 2)], op: move("a") }, h.value));
    await settle();
    expect(h.sends).toHaveLength(2);
    h.sends[1]!.gate.resolve({});
    await settle();
    expect(h.stops).toHaveLength(1); // the second stop waits for the first
    h.stops[0]!.gate.resolve();
    await settle();
    expect(first.value).toEqual({ status: "saved" });
    expect(second.value).toBe("pending");
    expect(queue.isSaving()).toBe(true);
    h.stops[1]!.gate.resolve();
    await settle();
    expect(second.value).toEqual({ status: "saved" });
    expect(queue.isSaving()).toBe(false);
  });
});

describe("10.8 AC4 — the first failure drops the rest", () => {
  it("the third change is never sent; the stop names what saved; results are saved, failed, dropped", async () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    const h = hooks();
    const first = watch(queue.enqueue({ patches: [at("a", 1)], op: move("a") }, h.value));
    const second = watch(queue.enqueue({ patches: [at("a", 2)], op: move("a") }, h.value));
    const third = watch(queue.enqueue({ patches: [at("a", 3)], op: move("a") }, h.value));
    await settle();
    h.sends[0]!.gate.resolve({});
    await settle();
    const error = new Error("500");
    h.sends[1]!.gate.reject(error);
    await settle();

    expect(h.sends).toHaveLength(2);
    expect(h.stops).toHaveLength(1);
    expect(h.stops[0]).toMatchObject({ saved: [move("a")], failed: true, failedChange: { patches: [at("a", 2)], op: move("a") } });
    expect(queue.accepts()).toBe(false);
    h.stops[0]!.gate.resolve();
    await settle();
    expect(first.value).toEqual({ status: "saved" });
    expect(second.value).toEqual({ status: "failed", error, retry: null }); // the third was queued behind it
    expect(third.value).toEqual({ status: "dropped" });
    expect(queue.isSaving()).toBe(false);
    expect(queue.accepts()).toBe(true);
    expect(h.sends).toHaveLength(2);
  });

  it("a stop step that throws still settles every change", async () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    const result = queue.enqueue(
      { patches: [at("a", 1)], op: move("a") },
      { send: () => Promise.resolve({}), onStop: () => Promise.reject(new Error("the re-read broke")) },
    );
    await expect(result).resolves.toEqual({ status: "saved" });
    expect(queue.isSaving()).toBe(false);
  });
});

describe("10.8 AC13 — Try again for a lone position move, even after a saved change", () => {
  it("a lone { position } change that fails with nothing behind it carries its patch", async () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    const h = hooks();
    const first = watch(queue.enqueue({ patches: [group("a", 1), group("b", 1)], op: link }, h.value));
    const second = watch(queue.enqueue({ patches: [at("c", 0)], op: move("c") }, h.value));
    await settle();
    h.sends[0]!.gate.resolve({});
    await settle();
    h.sends[1]!.gate.resolve({});
    await settle();
    const error = new Error("500");
    h.sends[2]!.gate.reject(error);
    await settle();
    h.stops[0]!.gate.resolve();
    await settle();
    expect(first.value).toEqual({ status: "saved" });
    expect(second.value).toEqual({ status: "failed", error, retry: at("c", 0) });
  });

  it("the same failure of a group patch carries nothing to re-send", async () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    const h = hooks();
    const only = watch(queue.enqueue({ patches: [group("a", null)], op: link }, h.value));
    await settle();
    const error = new Error("500");
    h.sends[0]!.gate.reject(error);
    await settle();
    h.stops[0]!.gate.resolve();
    await settle();
    expect(only.value).toEqual({ status: "failed", error, retry: null });
  });
});

describe("#399 — a save that never answers fails at REGROUP_SAVE_LIMIT_MS", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  afterEach(() => onlineManager.setOnline(true));

  it("minor 1072: offline when the limit fires, online again before the banner: a plain network error, not a timeout", async () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    const h = hooks();
    const only = watch(queue.enqueue({ patches: [at("a", 1)], op: move("a") }, h.value));
    onlineManager.setOnline(false);
    await vi.advanceTimersByTimeAsync(REGROUP_SAVE_LIMIT_MS);
    onlineManager.setOnline(true);
    h.stops[0]!.gate.resolve();
    await settle();

    const error = (only.value as Extract<ChangeResult, { status: "failed" }>).error;
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).isNetworkError).toBe(true);
    expect((error as ApiError).isTimedOut()).toBe(false);
    expect((error as ApiError).requestId).toBe("");
  });

  it("minor 1217: no signal since the page opened: a plain network error, not a timeout", async () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    const h = hooks();
    const only = watch(queue.enqueue({ patches: [at("a", 1)], op: move("a") }, h.value));
    // TanStack's manager assumes online until the browser fires `offline`, which a page opened offline never hears.
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      expect(onlineManager.isOnline()).toBe(true);
      await vi.advanceTimersByTimeAsync(REGROUP_SAVE_LIMIT_MS);
    } finally {
      onLine.mockRestore();
    }
    h.stops[0]!.gate.resolve();
    await settle();

    const error = (only.value as Extract<ChangeResult, { status: "failed" }>).error;
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).isNetworkError).toBe(true);
    expect((error as ApiError).isTimedOut()).toBe(false);
  });

  it("the change fails, its signal aborts, the change behind it is dropped, and the stop runs as failed", async () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    const h = hooks();
    const first = watch(queue.enqueue({ patches: [at("a", 1)], op: move("a") }, h.value));
    const second = watch(queue.enqueue({ patches: [at("b", 2)], op: move("b") }, h.value));
    await vi.advanceTimersByTimeAsync(REGROUP_SAVE_LIMIT_MS - 1);
    expect(h.sends).toHaveLength(1);
    expect(h.sends[0]!.signal.aborted).toBe(false);
    expect(h.stops).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(h.sends[0]!.signal.aborted).toBe(true);
    expect(h.stops).toHaveLength(1);
    expect(h.stops[0]!.failed).toBe(true);
    expect(queue.sending()).toBe(false);
    h.stops[0]!.gate.resolve();
    await settle();

    expect(first.value).toMatchObject({ status: "failed", retry: null });
    const error = (first.value as Extract<ChangeResult, { status: "failed" }>).error;
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).isNetworkError).toBe(true);
    expect((error as ApiError).isTimedOut()).toBe(true); // 1059: its own error, with no made-up request id
    expect((error as ApiError).requestId).toBe("");
    expect(second.value).toEqual({ status: "dropped" });
    expect(queue.isSaving()).toBe(false);
    expect(h.sends).toHaveLength(1);
  });

  it("a lone position move that times out carries its patch for Try again", async () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    const h = hooks();
    const only = watch(queue.enqueue({ patches: [at("a", 1)], op: move("a") }, h.value));
    await vi.advanceTimersByTimeAsync(REGROUP_SAVE_LIMIT_MS);
    h.stops[0]!.gate.resolve();
    await settle();
    expect(only.value).toMatchObject({ status: "failed", retry: at("a", 1) });
  });

  it("each PATCH has its own limit: two patches answering at 15 s each save (Review Focus 1)", async () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    const h = hooks();
    const only = watch(queue.enqueue({ patches: [group("a", 1), group("b", 1)], op: link }, h.value));
    await vi.advanceTimersByTimeAsync(15_000);
    h.sends[0]!.gate.resolve({});
    await vi.advanceTimersByTimeAsync(15_000);
    h.sends[1]!.gate.resolve({});
    await settle();
    expect(h.stops).toHaveLength(1);
    expect(h.stops[0]!.failed).toBe(false);
    h.stops[0]!.gate.resolve();
    await settle();
    expect(only.value).toEqual({ status: "saved" });
  });

  it("a save that answers in time leaves no timer behind", async () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    const h = hooks();
    const only = watch(queue.enqueue({ patches: [at("a", 1)], op: move("a") }, h.value));
    await settle();
    h.sends[0]!.gate.resolve({});
    await settle();
    h.stops[0]!.gate.resolve();
    await settle();
    expect(only.value).toEqual({ status: "saved" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a stop step that never answers (a hung re-read) lets go of the lock at the limit too (final review)", async () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    const h = hooks();
    const only = watch(queue.enqueue({ patches: [at("a", 1)], op: move("a") }, h.value));
    await vi.advanceTimersByTimeAsync(REGROUP_SAVE_LIMIT_MS); // the PATCH times out
    expect(h.stops).toHaveLength(1); // its stop step (the re-read) never answers
    expect(queue.isSaving()).toBe(true);
    expect(queue.accepts()).toBe(false);

    await vi.advanceTimersByTimeAsync(REGROUP_SAVE_LIMIT_MS - 1);
    expect(queue.isSaving()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(queue.isSaving()).toBe(false);
    expect(queue.accepts()).toBe(true);
    expect(only.value).toMatchObject({ status: "failed", retry: at("a", 1) });

    // A later change isn't held behind the hung step either.
    const next = watch(queue.enqueue({ patches: [at("a", 2)], op: move("a") }, h.value));
    await settle();
    h.sends[1]!.gate.resolve({});
    await settle();
    expect(h.stops).toHaveLength(2);
    h.stops[1]!.gate.resolve();
    await settle();
    expect(next.value).toEqual({ status: "saved" });
  });

  it("refactor 2 PR 7: an answer in the same tick as the limit loses (the limit's timer is set before the send starts)", async () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    const sameTick: QueueHooks = {
      send: () => new Promise((resolve) => setTimeout(() => resolve({}), REGROUP_SAVE_LIMIT_MS)),
      onStop: () => Promise.resolve(),
    };
    const only = watch(queue.enqueue({ patches: [at("a", 1)], op: move("a") }, sameTick));
    await vi.advanceTimersByTimeAsync(REGROUP_SAVE_LIMIT_MS);
    await settle();
    expect(only.value).toMatchObject({ status: "failed", retry: at("a", 1) });
    expect(((only.value as Extract<ChangeResult, { status: "failed" }>).error as ApiError).isTimedOut()).toBe(true);
  });

  it("a late answer from the timed-out save changes nothing (Review Focus 5)", async () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    const h = hooks();
    const only = watch(queue.enqueue({ patches: [at("a", 1)], op: move("a") }, h.value));
    await vi.advanceTimersByTimeAsync(REGROUP_SAVE_LIMIT_MS);
    h.stops[0]!.gate.resolve();
    await settle();
    const before = only.value;

    h.sends[0]!.gate.resolve({});
    await settle();
    expect(h.stops).toHaveLength(1);
    expect(h.sends).toHaveLength(1);
    expect(only.value).toBe(before);
    expect(queue.isSaving()).toBe(false);
  });
});

describe("#413 — a parked failure is shown only on its own workout", () => {
  const failure = (workoutId: string | null) => ({ error: new Error("x"), retry: null, plainMove: true, op: move("a"), workoutId });

  it("claim hands over a failure parked on that workout and drops one parked on another", () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    queue.park(failure("w1"));
    expect(queue.claim("w2")).toBeNull();
    expect(queue.parked()).toBeNull();

    const mine = failure("w1");
    queue.park(mine);
    expect(queue.claim("w1")).toBe(mine);
    expect(queue.parked()).toBeNull();
  });

  it("a claim that can't name its workout (nothing cached yet) still gets the failure, as before (code review)", () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    const mine = failure("w1");
    queue.park(mine);
    expect(queue.claim(null)).toBe(mine);
  });

  it("a failure parked with no workout (nothing was cached at the tap) is shown wherever it is claimed, as before", () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    const unknown = failure(null);
    queue.park(unknown);
    expect(queue.claim("w9")).toBe(unknown);
  });
});

describe("10.8 AC7 — reads wait for the queue", () => {
  it("resolves at once with no queue, and with a queue that has nothing to send", async () => {
    const client = new QueryClient();
    const none = watch(awaitRegroupIdle(client, KEY).then(() => "idle"));
    regroupQueueFor(client, ["workouts", "detail", "w"]);
    const empty = watch(awaitRegroupIdle(client, ["workouts", "detail", "w"]).then(() => "idle"));
    await settle();
    expect([none.value, empty.value]).toEqual(["idle", "idle"]);
  });

  it("stays pending while PATCHes are unsent, and resolves once the last one answered, so the stop step can read", async () => {
    const client = new QueryClient();
    const queue = regroupQueueFor(client, KEY);
    const h = hooks();
    void queue.enqueue({ patches: [at("a", 1), at("a", 2)], op: move("a") }, h.value);
    const idle = watch(awaitRegroupIdle(client, KEY).then(() => "idle"));
    await settle();
    h.sends[0]!.gate.resolve({});
    await settle();
    expect(idle.value).toBe("pending");
    h.sends[1]!.gate.resolve({});
    await settle();
    expect(idle.value).toBe("idle");
    expect(queue.isSaving()).toBe(true); // the stop step has not answered yet
    h.stops[0]!.gate.resolve();
  });

  it("a failure releases it too (the workout finished elsewhere: nothing waits forever)", async () => {
    const client = new QueryClient();
    const queue = regroupQueueFor(client, KEY);
    const h = hooks();
    void queue.enqueue({ patches: [at("a", 1)], op: move("a") }, h.value);
    void queue.enqueue({ patches: [at("a", 2)], op: move("a") }, h.value);
    const idle = watch(awaitRegroupIdle(client, KEY).then(() => "idle"));
    await settle();
    h.sends[0]!.gate.reject(new Error("409"));
    await settle();
    expect(idle.value).toBe("idle");
    h.stops[0]!.gate.resolve();
  });

  it("a read answered while a change was sent is thrown away and read again after the drain", async () => {
    const client = new QueryClient();
    const queue = regroupQueueFor(client, KEY);
    const h = hooks();
    const answers = [deferred<string>(), deferred<string>()];
    const read = vi.fn(() => answers[read.mock.calls.length - 1]!.promise);
    const result = watch(readWhenRegroupIdle(client, KEY, read));
    await settle();
    expect(read).toHaveBeenCalledTimes(1); // nothing was saving: the read went out

    void queue.enqueue({ patches: [at("a", 1)], op: move("a") }, h.value);
    answers[0]!.resolve("the order before the move");
    await settle();
    expect(result.value).toBe("pending");
    expect(read).toHaveBeenCalledTimes(1); // waits for the PATCH

    h.sends[0]!.gate.resolve({});
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
    answers[1]!.resolve("the order after the move");
    await settle();
    expect(result.value).toBe("the order after the move");
    h.stops[0]!.gate.resolve();
  });

  it("a read with nothing saving calls the client in the same tick", () => {
    const read = vi.fn(() => Promise.resolve("x"));
    void readWhenRegroupIdle(new QueryClient(), KEY, read);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("a read that went out before the workout had a queue is still read again", async () => {
    const client = new QueryClient();
    const answers = [deferred<string>(), deferred<string>()];
    const read = vi.fn(() => answers[read.mock.calls.length - 1]!.promise);
    const result = watch(readWhenRegroupIdle(client, KEY, read));
    const h = hooks();
    void regroupQueueFor(client, KEY).enqueue({ patches: [at("a", 1)], op: move("a") }, h.value);
    await settle();
    h.sends[0]!.gate.resolve({});
    await settle();
    answers[0]!.resolve("the order before the move");
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
    answers[1]!.resolve("the order after the move");
    await settle();
    expect(result.value).toBe("the order after the move");
    h.stops[0]!.gate.resolve();
  });
});

describe("minor 832 — a read canceled while it waits for the queue sends nothing", () => {
  it("minor 832: hold the queue, abort, release: the client is never called and the read rejects", async () => {
    const client = new QueryClient();
    const h = hooks();
    void regroupQueueFor(client, KEY).enqueue({ patches: [at("a", 1)], op: move("a") }, h.value);
    const controller = new AbortController();
    const read = vi.fn(() => Promise.resolve("x"));
    const result = readWhenRegroupIdle(client, KEY, read, { signal: controller.signal });
    const rejected = expect(result).rejects.toBeDefined();
    await settle();
    controller.abort();
    h.sends[0]!.gate.resolve({});
    await settle();
    expect(read).not.toHaveBeenCalled();
    await rejected;
    h.stops[0]!.gate.resolve();
  });

  it("minor 832: a read that waits and isn't aborted still reads once after the drain", async () => {
    const client = new QueryClient();
    const h = hooks();
    void regroupQueueFor(client, KEY).enqueue({ patches: [at("a", 1)], op: move("a") }, h.value);
    const controller = new AbortController();
    const read = vi.fn(() => Promise.resolve("x"));
    const result = watch(readWhenRegroupIdle(client, KEY, read, { signal: controller.signal }));
    await settle();
    expect(read).not.toHaveBeenCalled();
    h.sends[0]!.gate.resolve({});
    await settle();
    expect(read).toHaveBeenCalledTimes(1);
    expect(result.value).toBe("x");
    h.stops[0]!.gate.resolve();
  });

  it("minor 1133: a read answered after a change began, then the queue stops and the signal aborts: read once, and the call rejects", async () => {
    const client = new QueryClient();
    const h = hooks();
    const controller = new AbortController();
    const answers = [deferred<string>()];
    const read = vi.fn(() => answers[read.mock.calls.length - 1]?.promise ?? Promise.resolve("new"));
    const result = readWhenRegroupIdle(client, KEY, read, { signal: controller.signal }); // nothing saving: out at once
    const rejected = expect(result).rejects.toBeDefined();
    void regroupQueueFor(client, KEY).enqueue({ patches: [at("a", 1)], op: move("a") }, h.value);
    h.sends[0]!.gate.resolve({});
    await settle();
    controller.abort(); // the queue is no longer sending; the read's screen goes

    answers[0]!.resolve("old");
    await settle();

    expect(read).toHaveBeenCalledTimes(1);
    await rejected;
    h.stops[0]!.gate.resolve();
  });

  it("Review Focus 1: a read with nothing to wait for never touches the signal", async () => {
    let touched = 0;
    const controller = new AbortController();
    const context = {
      get signal() {
        touched += 1;
        return controller.signal;
      },
    };
    const none = vi.fn(() => Promise.resolve("x"));
    void readWhenRegroupIdle(new QueryClient(), KEY, none, context);
    expect(none).toHaveBeenCalledTimes(1);

    const client = new QueryClient();
    regroupQueueFor(client, KEY); // a queue with nothing sending
    const idle = vi.fn(() => Promise.resolve("x"));
    void readWhenRegroupIdle(client, KEY, idle, context);
    expect(idle).toHaveBeenCalledTimes(1);
    await settle();
    expect(touched).toBe(0);
  });
});

describe("minor 1122 — a stop step that throws is reported", () => {
  const CONTEXT = { source: "workouts", op: "regroup-stop" };

  it("minor 1122: a rejected stop step is reported once, and the next change still runs", async () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    const error = new Error("stop");
    const send = vi.fn(() => Promise.resolve({}));
    const onStop = vi.fn<QueueHooks["onStop"]>().mockRejectedValueOnce(error).mockResolvedValue(undefined);
    const value: QueueHooks = { send, onStop };
    await expect(queue.enqueue({ patches: [at("a", 1)], op: move("a") }, value)).resolves.toEqual({ status: "saved" });
    expect(observability.reportError.mock.calls).toEqual([[error, CONTEXT]]);
    await expect(queue.enqueue({ patches: [at("a", 2)], op: move("a") }, value)).resolves.toEqual({ status: "saved" });
    expect(send).toHaveBeenCalledTimes(2);
    expect(observability.reportError).toHaveBeenCalledTimes(1);
  });

  it("minor 1122: a stop step that throws before returning a promise is reported once too", async () => {
    const queue = regroupQueueFor(new QueryClient(), KEY);
    const error = new Error("stop");
    const onStop = (() => {
      throw error;
    }) as QueueHooks["onStop"];
    const value: QueueHooks = { send: () => Promise.resolve({}), onStop };
    await expect(queue.enqueue({ patches: [at("a", 1)], op: move("a") }, value)).resolves.toEqual({ status: "saved" });
    expect(observability.reportError.mock.calls).toEqual([[error, CONTEXT]]);
  });
});

describe("10.8 AC7 — reading a workout does not leave a queue behind (code review)", () => {
  it("a read of a key nobody regroups creates no queue", async () => {
    const client = new QueryClient();
    const key = ["workouts", "detail", "seen-once"];
    await readWhenRegroupIdle(client, key, () => Promise.resolve("x"));
    expect(hasRegroupQueue(client, key)).toBe(false);
    regroupQueueFor(client, key);
    expect(hasRegroupQueue(client, key)).toBe(true);
  });
});
