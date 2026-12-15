import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { WorkoutDetail } from "@sin/core";
import { ApiError } from "../../../api/problem";
import { memoryStorageAdapter } from "../../../storage/storage";
import { observability } from "../../../test/observabilityStub";
import { makeWorkoutDetail } from "../../../test/workoutFixtures";
import { fakeClient, makeQueryClient, wrapperWith } from "../../../test/workoutHarness";
import { useSetExerciseNote } from "../useWorkoutMutations";
import { createOutbox } from "./outbox";
import { createQueuedWorkoutClient } from "./queuedWorkoutClient";

function setup() {
  const workout = makeWorkoutDetail({ exercises: [{ modality: "weight_reps", name: "Bench", notes: "old" }] });
  const rest = fakeClient({ setExerciseNote: vi.fn(async () => workout.exercises[0]!) });
  // Offline and never started: ops stay queued, so we see exactly what the client enqueued.
  const outbox = createOutbox({ storage: memoryStorageAdapter(), rest, userId: "u1", isOnline: () => false });
  let cache: WorkoutDetail | null = workout;
  const client = createQueuedWorkoutClient({ rest, outbox, cached: () => cache });
  return { workout, rest, outbox, client, setCache: (w: WorkoutDetail | null) => (cache = w) };
}

describe("10.3 AC28 — QueuedWorkoutClient.setExerciseNote", () => {
  it("enqueues one note op, resolves at once with the projected exercise, and does not touch REST", async () => {
    const { workout, rest, outbox, client } = setup();
    const out = await client.setExerciseNote(workout.exercises[0]!.id, "new text");
    expect(out.notes).toBe("new text");
    expect(outbox.getState().ops).toEqual([expect.objectContaining({ kind: "note", workoutExerciseId: workout.exercises[0]!.id, body: { notes: "new text" } })]);
    expect(rest.setExerciseNote).not.toHaveBeenCalled();
  });
  it("two edits leave one op carrying the newer text", async () => {
    const { workout, outbox, client } = setup();
    await client.setExerciseNote(workout.exercises[0]!.id, "a");
    await client.setExerciseNote(workout.exercises[0]!.id, null);
    expect(outbox.getState().ops).toHaveLength(1);
    expect(outbox.getState().ops[0]).toMatchObject({ body: { notes: null } });
  });
  it("an exercise that is not in the cached workout falls back to REST", async () => {
    const { rest, client, setCache } = setup();
    setCache(null);
    await client.setExerciseNote("elsewhere", "x");
    expect(rest.setExerciseNote).toHaveBeenCalledWith("elsewhere", "x");
  });
});

describe("refactor 2 PR 3b §4.4 — a note on the direct path that fails is reported (Review focus 5)", () => {
  it("a network failure is reported as update-note-lost, and the caller still sees the same rejection", async () => {
    const { rest, client, setCache } = setup();
    setCache(null);
    const failure = ApiError.network("req-1", new TypeError("fetch failed"));
    vi.mocked(rest.setExerciseNote).mockRejectedValueOnce(failure);
    await expect(client.setExerciseNote("elsewhere", "x")).rejects.toBe(failure);
    expect(observability.reportError.mock.calls).toEqual([[failure, { source: "workouts", op: "update-note-lost" }]]);
  });

  it("a lost session is not reported (onAuthLost has it)", async () => {
    const { rest, client, setCache } = setup();
    setCache(null);
    const failure = ApiError.sessionExpired("req-1", new Error("login_required"));
    vi.mocked(rest.setExerciseNote).mockRejectedValueOnce(failure);
    await expect(client.setExerciseNote("elsewhere", "x")).rejects.toBe(failure);
    expect(observability.reportError).not.toHaveBeenCalled();
  });
});

describe("refactor 2 PR 3b-2 review — one failure, one report, through useSetExerciseNote", () => {
  async function failThroughHook(failure: unknown) {
    const { rest, client, setCache } = setup();
    setCache(null);
    vi.mocked(rest.setExerciseNote).mockRejectedValueOnce(failure);
    const { result } = renderHook(() => useSetExerciseNote(), { wrapper: wrapperWith(makeQueryClient(), client) });
    await act(async () => {
      await result.current.mutateAsync({ id: "elsewhere", notes: "x" }).catch(() => {});
    });
    return observability.reportError.mock.calls.map(([, context]) => context);
  }

  it("a failure the workouts rule calls unknown is reported once, by the mutation, as update-note", async () => {
    expect(await failThroughHook(new TypeError("odd"))).toEqual([{ source: "workouts", op: "update-note" }]);
  });

  it("a network failure is reported once, by the direct path, as update-note-lost", async () => {
    expect(await failThroughHook(ApiError.network("req-1", new TypeError("fetch failed")))).toEqual([
      { source: "workouts", op: "update-note-lost" },
    ]);
  });
});
