import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryStorageAdapter } from "../../../storage/storage";
import { createOutbox, outboxKey } from "./outbox";

const KEY = "30000000-0000-4000-8000-000000000001";
afterEach(() => vi.restoreAllMocks());

// Spec 06.6 §6.7: 06.2's guard is the fallback, where the browser lacks Web Locks or BroadcastChannel (`locks: null`).
describe("06.2 AC19, 06.6 AC26 — two tabs cannot corrupt the outbox (06.6 fallback)", () => {
  it("another tab's write sets conflict, stops sending and stops saving", async () => {
    const storage = memoryStorageAdapter();
    const setSpy = vi.spyOn(storage, "set");
    const rest = { createSet: vi.fn(), updateSet: vi.fn(), deleteSet: vi.fn(), setExerciseNote: vi.fn() };
    const outbox = createOutbox({ storage, rest, userId: "u1", isOnline: () => false, locks: null });
    const stop = outbox.start();

    window.dispatchEvent(new StorageEvent("storage", { key: outboxKey("u1"), newValue: "{}", storageArea: window.localStorage }));
    expect(outbox.getState().conflict).toBe(true);

    const writes = setSpy.mock.calls.length;
    outbox.enqueueCreate({ workoutId: "w", workoutExerciseId: "we", body: { clientGeneratedId: KEY, reps: 1, isComplete: true } });
    await outbox.drain({ force: true });
    expect(setSpy.mock.calls.length).toBe(writes);
    expect(rest.createSet).not.toHaveBeenCalled();
    stop();
  });

  it("after stop() another tab's write is ignored", () => {
    const outbox = createOutbox({ storage: memoryStorageAdapter(), rest: { createSet: vi.fn(), updateSet: vi.fn(), deleteSet: vi.fn(), setExerciseNote: vi.fn() }, userId: "u1", locks: null });
    outbox.start()();
    window.dispatchEvent(new StorageEvent("storage", { key: outboxKey("u1"), newValue: "{}", storageArea: window.localStorage }));
    expect(outbox.getState().conflict).toBe(false);
  });
});
