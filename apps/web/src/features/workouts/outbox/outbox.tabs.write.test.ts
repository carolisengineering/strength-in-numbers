import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { memoryStorageAdapter, type StorageAdapter } from "../../../storage/storage";
import { fakeTabBus, queuedTabLocks } from "../../../test/tabFakes";
import type { OutboxOp } from "./ops";
import { createOutbox, outboxKey, WRITE_STALL_MS } from "./outbox";

const USER = "u1";
const FILE = outboxKey(USER);
const WRITE = `sin:outbox-write:${USER}`;
const K1 = "30000000-0000-4000-8000-000000000001";
const K2 = "30000000-0000-4000-8000-000000000002";
const K3 = "30000000-0000-4000-8000-000000000003";

const never = () => new Promise<never>(() => {});
const rest = () => ({ createSet: vi.fn(never), updateSet: vi.fn(never), deleteSet: vi.fn(never), setExerciseNote: vi.fn(never) });
const body = (key: string) => ({ clientGeneratedId: key, reps: 5, isComplete: true });
const createOp = (key: string, over: Partial<OutboxOp> = {}): OutboxOp =>
  ({
    id: `op-${key.slice(-1)}`,
    workoutId: "w",
    workoutExerciseId: "we",
    userId: USER,
    status: "queued",
    attempted: false,
    attempts: 0,
    nextAttemptAt: 0,
    enqueuedAt: 0,
    kind: "create",
    target: { clientGeneratedId: key },
    body: body(key),
    ...over,
  }) as OutboxOp;

function stored(storage: StorageAdapter): OutboxOp[] {
  const raw = storage.get(FILE);
  return raw === null ? [] : (JSON.parse(raw) as { ops: OutboxOp[] }).ops;
}
const keysOf = (ops: readonly OutboxOp[]) => ops.map((o) => ("target" in o && "clientGeneratedId" in o.target ? o.target.clientGeneratedId : o.id));

/** Two tabs of one user over one storage, joined by a fake bus, with write locks granted only by hand. */
function twoTabs(options: { storage?: StorageAdapter } = {}) {
  const shared = options.storage ?? memoryStorageAdapter();
  const locks = queuedTabLocks();
  const bus = fakeTabBus();
  const open = (label: string) => {
    const tab = bus.tab(locks.forTab(label), label);
    const outbox = createOutbox({
      storage: tab.storage(shared),
      rest: rest(),
      userId: USER,
      isOnline: () => false,
      locks: tab.tabs.locks,
      channel: tab.tabs.channel(`sin:workouts:${USER}`),
      externalWrites: tab.externalWrites,
    });
    const stop = outbox.start();
    return { outbox, tab, stop };
  };
  const a = open("A");
  const b = open("B");
  /** A write by an outside writer (another bundle, a test), heard by both tabs. */
  const outside = (ops: OutboxOp[]) => {
    shared.set(FILE, JSON.stringify({ v: 1, userId: USER, ops, idMap: {} }));
    bus.announceWrite(null, FILE);
  };
  return { shared, locks, bus, A: a.outbox, B: b.outbox, tabA: a, tabB: b, outside };
}

beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-12-26T10:00:00Z") }));
afterEach(() => vi.useRealTimers());

describe("06.6 AC1 — two tabs never drop each other's change", () => {
  it("both tabs' sets are stored, in grant order, and each tab's view is the stored queue", () => {
    const { shared, locks, A, B } = twoTabs();
    A.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    B.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K2) });
    expect(locks.pending(WRITE)).toBe(2);
    locks.grantNext(WRITE);
    locks.grantNext(WRITE);
    expect(keysOf(stored(shared))).toEqual([K1, K2]);
    expect(B.getState().ops).toEqual(stored(shared));
    expect(A.getState().ops).toEqual(stored(shared));
  });

  it("a write that lands while the other tab's write waits loses nothing", () => {
    const { shared, locks, A, B } = twoTabs();
    B.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K2) });
    A.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    A.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K3) });
    locks.grantNext(WRITE); // B's
    expect(keysOf(A.getState().ops)).toEqual([K2, K1, K3]);
    locks.grantNext(WRITE); // A's, carrying both of its changes
    expect(keysOf(stored(shared))).toEqual([K2, K1, K3]);
    expect(locks.pending(WRITE)).toBe(0);
  });
});

describe("06.6 AC2 — a tab's own change shows at once", () => {
  it("listeners hear the new op before the write lock is granted", () => {
    const { shared, A } = twoTabs();
    const heard = vi.fn(() => A.getState().ops.length);
    A.subscribe(heard);
    A.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    expect(heard).toHaveBeenCalled();
    expect(heard.mock.results.at(-1)!.value).toBe(1);
    expect(stored(shared)).toEqual([]);
  });

  it("another tab's write keeps this tab's waiting change on top, and it is stored once", () => {
    const { shared, locks, A, B } = twoTabs();
    B.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K2) });
    A.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    locks.grantNext(WRITE); // B's lands; A reloads
    expect(keysOf(A.getState().ops)).toEqual([K2, K1]);
    locks.grantNext(WRITE);
    expect(keysOf(stored(shared)).filter((k) => k === K1)).toHaveLength(1);
  });
});

describe("06.6 AC3 — another tab's write is followed, not refused", () => {
  it("reloads this user's ops, keeps a sending op sending, and never sets conflict", () => {
    const { B, outside } = twoTabs();
    const heard = vi.fn();
    B.subscribe(heard);
    outside([createOp(K1, { status: "sending", attempted: true }), createOp(K2, { userId: "someone-else", id: "op-x" })]);
    expect(heard).toHaveBeenCalled();
    expect(B.getState().ops).toEqual([createOp(K1, { status: "sending", attempted: true })]);
    expect(B.getState().conflict).toBe(false);
    expect(B.getState().durable).toBe(true);
  });
});

describe("06.6 AC4 — coalescing runs on the stored copy", () => {
  it("an update of a create the other tab is sending is appended, not folded in", () => {
    const { shared, locks, B, outside } = twoTabs();
    B.enqueueUpdate({ workoutId: "w", workoutExerciseId: "we", target: { clientGeneratedId: K1 }, body: { reps: 9 } });
    // B made its change before it heard the create was stored and sending.
    outside([createOp(K1, { status: "sending", attempted: true })]);
    locks.grantNext(WRITE);
    const ops = stored(shared);
    expect(ops.map((o) => o.kind)).toEqual(["create", "update"]);
    expect(ops[0]).toMatchObject({ status: "sending", body: { reps: 5 } });
  });

  it("a delete of it is appended too", () => {
    const { shared, locks, B, outside } = twoTabs();
    outside([createOp(K1, { status: "sending", attempted: true })]);
    B.enqueueDelete({ workoutId: "w", workoutExerciseId: "we", target: { clientGeneratedId: K1 } });
    locks.grantNext(WRITE);
    expect(stored(shared).map((o) => o.kind)).toEqual(["create", "delete"]);
  });
});

describe("06.6 AC6 — whenStored resolves once the change is written", () => {
  it("is pending before the grant and resolves after it", async () => {
    const { shared, locks, A } = twoTabs();
    A.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    const done = vi.fn();
    void A.whenStored().then(done);
    await Promise.resolve();
    expect(done).not.toHaveBeenCalled();
    locks.grantNext(WRITE);
    await Promise.resolve();
    await Promise.resolve();
    expect(done).toHaveBeenCalledTimes(1);
    expect(stored(shared)).toHaveLength(1);
  });

  it("a write that throws still resolves it, with durable false (review focus 3)", async () => {
    const storage = memoryStorageAdapter();
    const throwing: StorageAdapter = { ...storage, set: () => { throw new Error("quota"); } };
    const { locks, A } = twoTabs({ storage: throwing });
    A.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    const stored = A.whenStored();
    locks.grantNext(WRITE);
    await stored;
    expect(A.getState().durable).toBe(false);
    expect(A.getState().ops).toHaveLength(1);
  });

  it("resolves at once with nothing waiting", async () => {
    const { A } = twoTabs();
    await expect(A.whenStored()).resolves.toBeUndefined();
  });
});

describe("06.6 AC9 — a write lock that never comes is taken", () => {
  it("after WRITE_STALL_MS the waiting write steals the lock and is stored once", async () => {
    const { shared, locks, B } = twoTabs();
    // A frozen tab was granted the lock and never runs.
    void locks.forTab("frozen").request(WRITE, {}, () => new Promise<void>(() => {})).catch(() => {});
    locks.grantNext(WRITE);
    B.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    expect(stored(shared)).toEqual([]);
    await vi.advanceTimersByTimeAsync(WRITE_STALL_MS);
    expect(keysOf(stored(shared))).toEqual([K1]);
    // The first request, granted later, finds nothing left to write.
    locks.grantNext(WRITE);
    expect(keysOf(stored(shared))).toEqual([K1]);
  });
});

describe("06.6 AC10 — closing a tab mid-write keeps the change", () => {
  it("pagehide writes the waiting change at once, without the lock", () => {
    const { shared, B } = twoTabs();
    B.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    window.dispatchEvent(new Event("pagehide"));
    expect(keysOf(stored(shared))).toEqual([K1]);
  });
});

describe("06.6 AC27 — a tab on the previous bundle loses nothing", () => {
  it("a snapshot written by a 06.2-style writer is merged under this tab's waiting change", () => {
    const { shared, locks, B, outside } = twoTabs();
    B.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K2) });
    outside([createOp(K1)]);
    expect(keysOf(B.getState().ops)).toEqual([K1, K2]);
    locks.grantNext(WRITE);
    expect(keysOf(stored(shared))).toEqual([K1, K2]);
  });
});

describe("06.6 — a write the storage drops silently (sign-out's write block)", () => {
  it("leaves this tab's own copy in memory: a later change doesn't undo an earlier one", () => {
    const inner = memoryStorageAdapter();
    let blocked = false;
    const storage: StorageAdapter = { ...inner, set: (k, v) => (blocked ? undefined : inner.set(k, v)) };
    const outbox = createOutbox({ storage, rest: rest(), userId: USER, isOnline: () => false });
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    blocked = true;
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K2) });
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K3) });
    expect(keysOf(outbox.getState().ops)).toEqual([K1, K2, K3]);
    expect(keysOf(stored(inner))).toEqual([K1]);
  });
});
