import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { memoryStorageAdapter, type StorageAdapter } from "../../../storage/storage";
import { blankProblem } from "../../../test/problems";
import { makeSet } from "../../../test/workoutFixtures";
import { fakeTabBus, queuedTabLocks } from "../../../test/tabFakes";
import type { OutboxOp } from "./ops";
import { createOutbox, HANDOFF_MS, outboxKey, type OutboxDeps } from "./outbox";

const USER = "u1";
const FILE = outboxKey(USER);
const SENDER = `sin:outbox-sender:${USER}`;
const K1 = "30000000-0000-4000-8000-000000000001";
const K2 = "30000000-0000-4000-8000-000000000002";

interface Held {
  resolve: (row: unknown) => void;
  reject: (error: unknown) => void;
}

/** A REST client whose every call waits until the test answers it. */
function heldRest() {
  const held: Held[] = [];
  const hold = () =>
    vi.fn(
      () =>
        new Promise((resolve, reject) => {
          held.push({ resolve, reject });
        }),
    );
  const rest = { createSet: hold(), updateSet: hold(), deleteSet: hold(), setExerciseNote: hold() };
  return { rest, held };
}

/** Tabs of one user over one storage, sharing a lock manager (granted on the next microtask) and a channel bus. */
function tabsOf(options: { storage?: StorageAdapter } = {}) {
  const shared = options.storage ?? memoryStorageAdapter();
  const locks = queuedTabLocks({ autoGrant: true });
  const bus = fakeTabBus();
  const open = (label: string, over: Partial<OutboxDeps> & { online?: boolean } = {}) => {
    const tab = bus.tab(locks.forTab(label), label);
    const { rest, held } = heldRest();
    const visibility = { visible: true };
    const posted: unknown[] = [];
    const channel = tab.tabs.channel(`sin:workouts:${USER}`);
    const spied = { ...channel, post: (m: unknown) => (posted.push(m), channel.post(m)) };
    let online = over.online ?? true;
    const onSynced = vi.fn();
    const outbox = createOutbox({
      storage: tab.storage(shared),
      rest: rest as unknown as OutboxDeps["rest"],
      userId: USER,
      isOnline: () => online,
      locks: tab.tabs.locks,
      channel: spied,
      externalWrites: tab.externalWrites,
      isVisible: () => visibility.visible,
      onSynced,
      ...over,
    });
    let stop: (() => void) | null = null;
    return {
      label,
      tab,
      outbox,
      rest,
      held,
      posted,
      onSynced,
      start: () => (stop = outbox.start()),
      stop: () => stop?.(),
      setOnline: (value: boolean) => (online = value),
      /** This tab comes to the front or goes to the back (a `visibilitychange` every tab hears; each reads its own). */
      show: (visible: boolean) => {
        visibility.visible = visible;
        document.dispatchEvent(new Event("visibilitychange"));
      },
      types: () => posted.map((m) => (m as { type: string }).type),
    };
  };
  const stored = (): OutboxOp[] => {
    const raw = shared.get(FILE);
    return raw === null ? [] : (JSON.parse(raw) as { ops: OutboxOp[] }).ops;
  };
  return { shared, locks, bus, open, stored };
}

const body = (key: string) => ({ clientGeneratedId: key, reps: 5, isComplete: true });
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-12-26T10:00:00Z") }));
afterEach(() => vi.useRealTimers());

describe("06.6 AC11 — only the sender sends", () => {
  it("B never calls its REST; A sends B's create once it is stored", async () => {
    const t = tabsOf();
    const A = t.open("A");
    const B = t.open("B");
    A.start();
    await settle();
    B.start();
    await settle();
    expect(A.outbox.isSender()).toBe(true);
    expect(B.outbox.isSender()).toBe(false);
    B.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    await settle();
    expect(B.rest.createSet).not.toHaveBeenCalled();
    expect(A.rest.createSet).toHaveBeenCalledOnce();
    expect(A.rest.createSet).toHaveBeenCalledWith("we", body(K1), expect.anything());
    A.held[0]!.resolve(makeSet({ clientGeneratedId: K1 }));
    await settle();
    expect(t.stored()).toEqual([]);
    expect(B.outbox.getState().ops).toEqual([]);
    A.stop();
    B.stop();
  });
});

describe("06.6 AC12 — the tab in front takes over, after the send in flight", () => {
  it("B comes to the front while A sends: B asks, A answers at once, finishes its send, then lets go", async () => {
    const t = tabsOf();
    const A = t.open("A");
    const B = t.open("B");
    A.start();
    await settle();
    B.start();
    await settle();
    A.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    A.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K2) });
    await settle();
    expect(A.rest.createSet).toHaveBeenCalledOnce();

    A.show(false);
    B.show(true);
    await settle();
    expect(B.types()).toContain("handoff");
    expect(A.types()).toContain("handoff-ack");
    // A is still sending its first create: nobody has the second yet.
    expect(B.rest.createSet).not.toHaveBeenCalled();
    expect(t.locks.holder(SENDER)).toBe("A");

    A.held[0]!.resolve(makeSet({ clientGeneratedId: K1 }));
    await settle();
    expect(t.locks.holder(SENDER)).toBe("B");
    expect(A.outbox.isSender()).toBe(false);
    expect(B.rest.createSet).toHaveBeenCalledOnce();
    expect(B.rest.createSet).toHaveBeenCalledWith("we", body(K2), expect.anything());
    expect(A.rest.createSet).toHaveBeenCalledOnce();
    // No steal followed the answered hand-off.
    await vi.advanceTimersByTimeAsync(HANDOFF_MS);
    expect(t.locks.holder(SENDER)).toBe("B");
    A.stop();
    B.stop();
  });

  it("Review focus 2: A goes to the back while B is already in front: A says so, and B asks", async () => {
    const t = tabsOf();
    const A = t.open("A");
    const B = t.open("B");
    A.start();
    await settle();
    B.start();
    await settle();
    expect(B.types()).not.toContain("handoff");
    A.show(false); // B's own flag is already visible; A's event reaches both, and only A is hidden
    await settle();
    expect(A.types()).toContain("sender-hidden");
    expect(B.types()).toContain("handoff");
    await settle();
    expect(t.locks.holder(SENDER)).toBe("B");
    A.stop();
    B.stop();
  });
});

describe("06.6 AC13 — a sender that doesn't answer is taken from", () => {
  it("after HANDOFF_MS, B steals; A's late answer changes nothing; B sends the op again; the queue ends empty", async () => {
    const t = tabsOf();
    const A = t.open("A");
    const B = t.open("B");
    A.start();
    await settle();
    B.start();
    await settle();
    A.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    await settle();
    expect(A.rest.createSet).toHaveBeenCalledOnce();
    expect(t.stored()[0]).toMatchObject({ status: "sending" });

    A.tab.close(); // frozen: it hears nothing and answers nothing
    B.outbox.requestSending();
    await settle();
    expect(A.types()).not.toContain("handoff-ack");
    await vi.advanceTimersByTimeAsync(HANDOFF_MS);
    expect(t.locks.holder(SENDER)).toBe("B");
    expect(B.rest.createSet).toHaveBeenCalledOnce();
    expect(B.outbox.getState().ops[0]).toMatchObject({ status: "sending", attempted: true, attempts: 2 });

    const posted = A.posted.length;
    A.held[0]!.resolve(makeSet({ clientGeneratedId: K1 }));
    await settle();
    expect(A.onSynced).not.toHaveBeenCalled();
    expect(A.posted).toHaveLength(posted);

    B.held[0]!.resolve(makeSet({ clientGeneratedId: K1 }));
    await settle();
    expect(B.onSynced).toHaveBeenCalledOnce();
    expect(t.stored()).toEqual([]);
    A.stop();
    B.stop();
  });

  it("a failure A meets after the steal is not recorded either", async () => {
    const t = tabsOf();
    const A = t.open("A");
    const B = t.open("B");
    A.start();
    await settle();
    B.start();
    await settle();
    A.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    await settle();
    A.tab.close();
    B.outbox.requestSending();
    await vi.advanceTimersByTimeAsync(HANDOFF_MS);
    A.held[0]!.reject(blankProblem(422, { requestId: "req-1" }));
    await settle();
    expect(t.stored()[0]).toMatchObject({ status: "sending" });
    expect(t.stored()[0]!.failure).toBeUndefined();
    A.stop();
    B.stop();
  });
});

describe("06.6 AC14 — a closing sender hands over", () => {
  it("A's stop lets B take over: B sends what A had on its way", async () => {
    const t = tabsOf();
    const A = t.open("A");
    const B = t.open("B");
    A.start();
    await settle();
    B.start();
    await settle();
    A.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    await settle();
    A.stop();
    await settle();
    expect(t.locks.holder(SENDER)).toBe("B");
    expect(B.rest.createSet).toHaveBeenCalledOnce();
    B.stop();
  });

  it("Review focus 1: a tab built while A sends shows the op as sending", async () => {
    const t = tabsOf();
    const A = t.open("A");
    A.start();
    await settle();
    A.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    await settle();
    const C = t.open("C");
    expect(C.outbox.getState().ops[0]).toMatchObject({ status: "sending" });
    C.start();
    await settle();
    expect(C.outbox.getState().ops[0]).toMatchObject({ status: "sending" });
    expect(t.stored()[0]).toMatchObject({ status: "sending", attempts: 1 });
    A.stop();
    C.stop();
  });
});

describe("06.6 AC16 — Retry now in a tab that doesn't send", () => {
  it("B posts retry, and A runs a forced attempt while offline", async () => {
    const t = tabsOf();
    const A = t.open("A", { online: false });
    const B = t.open("B", { online: false });
    A.start();
    await settle();
    B.start();
    await settle();
    B.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    await settle();
    expect(A.rest.createSet).not.toHaveBeenCalled();
    B.outbox.retryNow();
    await settle();
    expect(B.types()).toContain("retry");
    expect(B.rest.createSet).not.toHaveBeenCalled();
    expect(A.rest.createSet).toHaveBeenCalledOnce();
    A.stop();
    B.stop();
  });
});

describe("06.6 AC17 — a removed exercise's late 404 is done in the sending tab", () => {
  it("B's dropExercise reaches A, whose 404 for that exercise's set is done, not failed", async () => {
    const t = tabsOf();
    const A = t.open("A");
    const B = t.open("B");
    A.start();
    await settle();
    B.start();
    await settle();
    A.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    await settle();
    B.outbox.dropExercise("we");
    await settle();
    expect(B.types()).toContain("exercise-removed");
    A.held[0]!.reject(blankProblem(404, { requestId: "req-1" }));
    await settle();
    expect(t.stored()).toEqual([]);
    expect(A.outbox.getState().ops).toEqual([]);
    A.stop();
    B.stop();
  });
});
