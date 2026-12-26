import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { outboxTabs as tabsOf } from "../../../test/outboxTabs";
import { blankProblem } from "../../../test/problems";
import { makeSet } from "../../../test/workoutFixtures";
import type { StorageAdapter } from "../../../storage/storage";
import { HANDOFF_MS, outboxKey, SEND_TIMEOUT_MS } from "./outbox";

const USER = "u1";
const SENDER = `sin:outbox-sender:${USER}`;
const K1 = "30000000-0000-4000-8000-000000000001";
const K2 = "30000000-0000-4000-8000-000000000002";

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

describe("06.6 AC9, AC11 — the sender sends the op as stored", () => {
  it("final review: another tab's edit folded into a set while its sending mark waits goes on the wire", async () => {
    const t = tabsOf();
    const A = t.open("A");
    const B = t.open("B");
    A.start();
    await settle();
    B.start();
    await settle();
    A.setOnline(false);
    B.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    await settle();
    A.setOnline(true);
    B.outbox.enqueueUpdate({ workoutId: "w", workoutExerciseId: "we", target: { clientGeneratedId: K1 }, body: { reps: 9 } });
    void A.outbox.drain();
    await settle();
    expect(A.rest.createSet).toHaveBeenCalledOnce();
    expect(A.rest.createSet).toHaveBeenCalledWith("we", { ...body(K1), reps: 9 }, expect.anything());
    A.held[0]!.resolve(makeSet({ clientGeneratedId: K1, reps: 9 }));
    await settle();
    expect(t.stored()).toEqual([]);
    A.stop();
    B.stop();
  });
});

describe("06.6 AC12, AC13 — a hand-off reaches the tab that asked", () => {
  it("final review: after a steal, the stealing tab keeps one request in line, so a later hand-off goes on", async () => {
    const t = tabsOf();
    const A = t.open("A");
    const B = t.open("B");
    A.start();
    await settle();
    B.start();
    await settle();
    A.tab.close();
    B.outbox.requestSending();
    await vi.advanceTimersByTimeAsync(HANDOFF_MS);
    expect(t.locks.holder(SENDER)).toBe("B");
    A.stop();
    const C = t.open("C");
    C.start();
    await settle();
    C.outbox.requestSending();
    await settle();
    expect(B.types()).toContain("handoff-ack");
    expect(t.locks.holder(SENDER)).toBe("C");
    B.stop();
    C.stop();
  });

  it("final review: an answered ask that a third tab's place in line beats is asked again, and the tab in front sends", async () => {
    const t = tabsOf();
    const A = t.open("A");
    const C = t.open("C", { isVisible: () => false });
    const B = t.open("B");
    A.start();
    await settle();
    C.start();
    await settle();
    B.start();
    await settle();
    B.outbox.requestSending();
    await settle();
    expect(A.types()).toContain("handoff-ack");
    expect(t.locks.holder(SENDER)).toBe("C");
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS + HANDOFF_MS);
    expect(t.locks.holder(SENDER)).toBe("B");
    A.stop();
    B.stop();
    C.stop();
  });
});

describe("06.6 AC12 — a tab opened in front takes over", () => {
  it("code review: A went to the back before B was listening; B, opened in front, ends up sending", async () => {
    const t = tabsOf();
    const A = t.open("A");
    A.start();
    await settle();
    A.show(false);
    await settle();
    const B = t.open("B");
    B.start();
    await settle();
    expect(t.locks.holder(SENDER)).toBe("B");
    A.stop();
    B.stop();
  });
});

describe("06.6 AC11, AC12 — a tab that can't store its sets sends them itself", () => {
  it("code review: B's storage refuses the write, so only B has the set; B takes over and sends it", async () => {
    const t = tabsOf();
    const A = t.open("A");
    let full = false;
    const storage: StorageAdapter = {
      get: (k) => t.shared.get(k),
      set: (k, v) => {
        if (full) throw new DOMException("full", "QuotaExceededError");
        t.shared.set(k, v);
      },
      remove: (k) => t.shared.remove(k),
      keys: () => t.shared.keys(),
    };
    const B = t.open("B", { storage });
    A.start();
    await settle();
    B.start();
    await settle();
    full = true;
    B.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    await settle();
    expect(A.rest.createSet).not.toHaveBeenCalled();
    expect(B.rest.createSet).toHaveBeenCalledOnce();
    A.stop();
    B.stop();
  });
});

const FILE = outboxKey("u1");
const fileOps = (t: ReturnType<typeof tabsOf>) => (JSON.parse(t.shared.get(FILE)!) as { ops: Record<string, unknown>[] }).ops;
const putOps = (t: ReturnType<typeof tabsOf>, ops: unknown[]) => {
  const file = JSON.parse(t.shared.get(FILE)!) as { ops: unknown[] };
  t.shared.set(FILE, JSON.stringify({ ...file, ops }));
};

describe("06.6 AC7, AC27 — a file this bundle can't read is never overwritten", () => {
  it("code review: a newer tab's op this bundle can't parse: A stops writing and sending, and the file keeps it", async () => {
    const t = tabsOf();
    const A = t.open("A");
    A.start();
    await settle();
    A.setOnline(false);
    A.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    await settle();
    const [first] = fileOps(t);
    const newer = { ...first, id: "op-newer", body: { ...(first!.body as object), setType: "a-later-type" } };
    putOps(t, [first, newer]);
    A.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K2) });
    await settle();
    expect(fileOps(t).map((o) => o.id)).toEqual([first!.id, "op-newer"]);
    expect(A.outbox.getState().conflict).toBe(true);
    expect(A.outbox.isSender()).toBe(false);
    A.stop();
  });

  it("code review: an op of an unknown kind keeps its place when an op before it lands", async () => {
    const t = tabsOf();
    const A = t.open("A");
    A.start();
    await settle();
    A.setOnline(false);
    A.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    await settle();
    const [first] = fileOps(t);
    putOps(t, [first, { ...first, id: "op-lap", kind: "lap" }]);
    A.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K2) });
    await settle();
    expect(fileOps(t).map((o) => o.kind)).toEqual(["create", "lap", "create"]);
    A.setOnline(true);
    void A.outbox.drain();
    await settle();
    A.held[0]!.resolve(makeSet({ clientGeneratedId: K1 }));
    await settle();
    expect(fileOps(t).map((o) => o.kind)).toEqual(["lap", "create"]);
    A.stop();
  });
});

describe("06.6 AC3, AC11 — the sender follows the file even when its own write fails", () => {
  it("deferred minor: A's storage refuses its writes; A still hears B's set and sends it after its own", async () => {
    const t = tabsOf();
    let full = false;
    const storage: StorageAdapter = {
      get: (k) => t.shared.get(k),
      set: (k, v) => {
        if (full) throw new DOMException("full", "QuotaExceededError");
        t.shared.set(k, v);
      },
      remove: (k) => t.shared.remove(k),
      keys: () => t.shared.keys(),
    };
    const A = t.open("A", { storage });
    const B = t.open("B");
    A.start();
    await settle();
    B.start();
    await settle();
    full = true;
    A.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    await settle();
    B.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K2) });
    await settle();
    expect(A.outbox.getState().ops.map((o) => o.kind)).toEqual(["create", "create"]);
    A.held[0]!.resolve(makeSet({ clientGeneratedId: K1 }));
    await settle();
    expect(A.rest.createSet).toHaveBeenCalledTimes(2);
    expect(A.rest.createSet).toHaveBeenLastCalledWith("we", body(K2), expect.anything());
    full = false;
    A.held[1]!.resolve(makeSet({ clientGeneratedId: K2 }));
    await settle();
    expect(t.stored()).toEqual([]);
    A.stop();
    B.stop();
  });
});

describe("06.6 AC6 — a write the storage takes again stores what waited", () => {
  it("deferred minor: a refused set is written with the next change once the storage takes it, and durable is true again", async () => {
    const t = tabsOf();
    let full = false;
    const storage: StorageAdapter = {
      get: (k) => t.shared.get(k),
      set: (k, v) => {
        if (full) throw new DOMException("full", "QuotaExceededError");
        t.shared.set(k, v);
      },
      remove: (k) => t.shared.remove(k),
      keys: () => t.shared.keys(),
    };
    const A = t.open("A", { storage });
    A.start();
    await settle();
    A.setOnline(false);
    full = true;
    A.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    await settle();
    expect(t.stored()).toEqual([]);
    expect(A.outbox.getState().durable).toBe(false);
    full = false;
    A.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K2) });
    await settle();
    expect(t.stored().map((o) => (o as { body: { clientGeneratedId: string } }).body.clientGeneratedId)).toEqual([K1, K2]);
    expect(A.outbox.getState().durable).toBe(true);
    A.stop();
  });
});

describe("06.6 AC3 — a tab starts from the file as it is then", () => {
  it("deferred minor: B's write between A's construction and A's start shows in A once it starts", async () => {
    const t = tabsOf();
    const B = t.open("B");
    B.start();
    await settle();
    B.setOnline(false);
    const A = t.open("A");
    B.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    await settle();
    expect(A.outbox.getState().ops).toEqual([]);
    A.start();
    await settle();
    expect(A.outbox.getState().ops.map((o) => o.kind)).toEqual(["create"]);
    A.stop();
    B.stop();
  });
});
