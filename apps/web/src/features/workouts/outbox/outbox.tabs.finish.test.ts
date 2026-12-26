import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { observability } from "../../../test/observabilityStub";
import { outboxTabs } from "../../../test/outboxTabs";
import { blankProblem } from "../../../test/problems";
import { makeSet, makeWorkoutDetail } from "../../../test/workoutFixtures";
import type { FinishMeta } from "./ops";

const USER = "u1";
const WRITE = `sin:outbox-write:${USER}`;
const K1 = "30000000-0000-4000-8000-000000000001";
const K2 = "30000000-0000-4000-8000-000000000002";
const ENDED = "2026-12-26T10:30:00.000Z";
const META: FinishMeta = { startedAt: "2026-12-26T09:30:00.000Z", exerciseCount: 1, setCount: 1, endedEarly: false, unloggedPlannedSets: 0, hadPlannedDuration: false };

const body = (key: string) => ({ clientGeneratedId: key, reps: 5, isComplete: true });
const settle = () => vi.advanceTimersByTimeAsync(0);
const finished = () => ({ ...makeWorkoutDetail({ endedAt: ENDED }), newRecords: [] });

beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-12-26T10:00:00Z") }));
afterEach(() => vi.useRealTimers());

async function started() {
  const t = outboxTabs();
  const A = t.open("A");
  const B = t.open("B");
  A.start();
  await settle();
  B.start();
  await settle();
  return { t, A, B };
}

describe("06.6 AC5 — a send starts only once its sending mark is stored", () => {
  it("while another write holds the write lock, the request waits; after the write that stores `sending`, it goes", async () => {
    const { t, A, B } = await started();
    // B holds the write lock and doesn't let go yet.
    let release!: () => void;
    void t.locks.forTab("B").request(WRITE, {}, () => new Promise<void>((r) => (release = r)));
    await settle();
    A.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    await settle();
    expect(A.rest.createSet).not.toHaveBeenCalled();
    release();
    await settle();
    expect(A.rest.createSet).toHaveBeenCalledOnce();
    expect(t.stored()[0]).toMatchObject({ status: "sending" });
    A.stop();
    B.stop();
  });
});

describe("06.6 AC8 — a change doesn't re-check what its caller was told", () => {
  it("B's set, made before B saw A's stored finish, is stored before the finish and sent first", async () => {
    const t = outboxTabs();
    const A = t.open("A", { online: false });
    const B = t.open("B", { online: false });
    A.start();
    await settle();
    B.start();
    await settle();
    A.outbox.enqueueFinish({ workoutId: "w", body: { endedAt: ENDED }, meta: META });
    B.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    await settle();
    expect(t.stored().map((o) => o.kind)).toEqual(["finish", "create"]);
    A.setOnline(true);
    void A.outbox.drain();
    await settle();
    expect(A.held.map((h) => h.method)).toEqual(["createSet"]);
    A.held[0]!.resolve(makeSet({ clientGeneratedId: K1 }));
    await settle();
    expect(A.held.map((h) => h.method)).toEqual(["createSet", "finish"]);
    A.stop();
    B.stop();
  });

  it("two Finish taps of one workout, one per tab before either is stored, store one finish op; both waiters hear it land", async () => {
    const t = outboxTabs();
    const A = t.open("A", { online: false });
    const B = t.open("B", { online: false });
    A.start();
    await settle();
    B.start();
    await settle();
    const a = A.outbox.enqueueFinish({ workoutId: "w", body: { endedAt: ENDED }, meta: META });
    const b = B.outbox.enqueueFinish({ workoutId: "w", body: { endedAt: ENDED }, meta: META });
    await settle();
    expect(t.stored().filter((o) => o.kind === "finish")).toHaveLength(1);
    const heardA = A.outbox.whenFinishSettles(a, 60_000);
    const heardB = B.outbox.whenFinishSettles(b, 60_000);
    A.setOnline(true);
    void A.outbox.drain();
    await settle();
    A.held[0]!.resolve(finished());
    await settle();
    await expect(heardA).resolves.toBe("landed");
    await expect(heardB).resolves.toBe("landed");
    expect(t.stored()).toEqual([]);
    A.stop();
    B.stop();
  });
});

describe("06.6 AC18 — the sender tells the other tabs each outcome (outbox side)", () => {
  it("a landed create reaches B's onRemoteOutcome with the server's row, after B's copy has it gone", async () => {
    const { t, A, B } = await started();
    B.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    await settle();
    const row = makeSet({ clientGeneratedId: K1 });
    A.held[0]!.resolve(row);
    await settle();
    expect(A.onSynced).toHaveBeenCalledOnce();
    expect(B.onSynced).not.toHaveBeenCalled();
    expect(B.onRemoteOutcome).toHaveBeenCalledOnce();
    const [message] = B.onRemoteOutcome.mock.calls[0]!;
    expect(message).toMatchObject({ type: "synced", op: { target: { clientGeneratedId: K1 } }, row: { id: row.id } });
    expect(B.outbox.getState().ops).toEqual([]);
    expect(B.outbox.getState().idMap[K1]).toEqual({ setId: row.id, workoutId: "w" });
    expect(t.stored()).toEqual([]);
    A.stop();
    B.stop();
  });

  it("a failed op reaches B as failed, carrying its stored failure", async () => {
    const { A, B } = await started();
    A.outbox.enqueueDelete({ workoutId: "w", workoutExerciseId: "we", target: { setId: "s1" } });
    await settle();
    A.held[0]!.reject(blankProblem(422, { requestId: "req-1" }));
    await settle();
    expect(B.onRemoteOutcome).toHaveBeenCalledWith(expect.objectContaining({ type: "failed", op: expect.objectContaining({ kind: "delete", status: "failed", failure: expect.objectContaining({ status: 422 }) }) }));
    A.stop();
    B.stop();
  });

  it("the tab that discards posts discarded, after its own onDiscarded", async () => {
    const { A, B } = await started();
    A.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K2) });
    await settle();
    A.held[0]!.reject(blankProblem(422, { requestId: "req-1" }));
    await settle();
    const failed = B.outbox.getState().ops[0]!;
    B.outbox.discard(failed.id);
    await settle();
    expect(B.types()).toContain("discarded");
    expect(A.onRemoteOutcome).toHaveBeenCalledWith(expect.objectContaining({ type: "discarded", ops: [expect.objectContaining({ id: failed.id })] }));
    A.stop();
    B.stop();
  });

  it("a landed finish reaches B as finish-synced, before B's waiter resolves", async () => {
    const { A, B } = await started();
    const id = B.outbox.enqueueFinish({ workoutId: "w", body: { endedAt: ENDED }, meta: META });
    await settle();
    const order: string[] = [];
    B.onRemoteOutcome.mockImplementation((m: { type: string }) => order.push(m.type));
    void B.outbox.whenFinishSettles(id, 60_000).then((r) => order.push(r));
    A.held[0]!.resolve(finished());
    await settle();
    expect(order).toEqual(["finish-synced", "landed"]);
    A.stop();
    B.stop();
  });

  it("a receiver whose onRemoteOutcome throws reports `remote-outcome`, and its waiter still lands", async () => {
    const { A, B } = await started();
    const id = B.outbox.enqueueFinish({ workoutId: "w", body: { endedAt: ENDED }, meta: META });
    await settle();
    B.onRemoteOutcome.mockImplementation(() => {
      throw new Error("cache write failed");
    });
    const settled = B.outbox.whenFinishSettles(id, 60_000);
    A.held[0]!.resolve(finished());
    await settle();
    await expect(settled).resolves.toBe("landed");
    expect(observability.reportError).toHaveBeenCalledWith(expect.any(Error), { source: "workout-outbox", op: "remote-outcome" });
    A.stop();
    B.stop();
  });

  it("nothing is posted for a send whose answer came after a steal", async () => {
    const { A, B } = await started();
    A.outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: body(K1) });
    await settle();
    A.tab.close();
    B.outbox.requestSending();
    await vi.advanceTimersByTimeAsync(2000);
    A.held[0]!.resolve(makeSet({ clientGeneratedId: K1 }));
    await settle();
    expect(B.onRemoteOutcome).not.toHaveBeenCalled();
    A.stop();
    B.stop();
  });
});
