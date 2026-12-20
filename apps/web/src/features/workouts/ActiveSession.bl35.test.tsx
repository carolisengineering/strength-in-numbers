import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { onlineManager } from "@tanstack/react-query";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkoutDetail } from "@sin/core";
import { localStorageAdapter } from "../../storage/storage";
import { API_BASE_URL, USER_ID } from "../../test/catalogHarness";
import { server } from "../../test/msw/server";
import { quiet } from "../../test/quiet";
import { pinTimeZone } from "../../test/timeZone";
import { makeSet, makeWorkoutDetail, type ExerciseSpec } from "../../test/workoutFixtures";
import { exerciseId, makeExercise } from "../../test/catalogFixtures";
import { createWorkoutFake, problemResponse } from "../../test/workoutFake";
import { cleanupApp, deferred, prepareApp, renderApp } from "../../test/workoutHarness";
import { card, changeTimeButton, logButton, makeCurrent, optionsButton } from "../../test/sessionHelpers";
import { DRAFTS_KEY } from "./drafts/draftStore";
import { outboxKey } from "./outbox/outbox";
import { WORKOUT_KEYS } from "./queries";
import { REST_KEY } from "./restStore";
import { SECTION_COPY } from "./sections/sectionCopy";
import { stubOnline } from "../../test/onlineStub";
import { auth } from "../../test/authStub";
import { observability } from "../../test/observabilityStub";

/**
 * BL-35 (owner report 2026-10-27): removing an exercise mid-workout once took the lifter out of the workout. Two paths
 * are fixed here: a `404` on a write while the workout is still active cleared the drafts and the rest timer, and a
 * removed exercise's queued set was sent after the remove, failed, and locked Finish.
 */

pinTimeZone("Europe/London");
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true, now: new Date("2026-10-18T10:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
  cleanupApp();
});
const online = stubOnline();

// A rest starts only while a planned set is left (restAfterLog, D8).
const planned = (n: number) => Array.from({ length: n }, () => ({ setType: "working" as const, repsLow: 5, repsHigh: 5, weight: 60, weightUnit: "kg" as const }));
const x = (): ExerciseSpec => ({ modality: "weight_reps", name: "Squat", restSeconds: 90, plannedSets: planned(4), sets: [makeSet({ setNumber: 1, weight: 60, reps: 5 })] });
const y = (): ExerciseSpec => ({ modality: "weight_reps", name: "Row", sets: [makeSet({ setNumber: 1, weight: 40, reps: 8 })] });

type App = Awaited<ReturnType<typeof setup>>;

async function setup() {
  const active = makeWorkoutDetail({ startedAt: "2026-10-18T09:05:00.000Z", localDate: "2026-10-18", tzOffsetMinutes: 60, exercises: [x(), y()] });
  const fake = createWorkoutFake({ active });
  prepareApp({ auth, fake });
  const app = renderApp("/app/workouts");
  await screen.findByRole("heading", { name: "Workout" });
  const rowId = active.exercises.find((e) => e.exerciseNameSnapshot === "Row")!.id;
  return { fake, active, rowId, ...app };
}

const bench = makeExercise({ id: exerciseId(1), name: "Bench Press" });

/** `setup()` with Bench Press in the picker: this file's other tests add no exercise. */
async function setupWithBench() {
  const active = makeWorkoutDetail({ startedAt: "2026-10-18T09:05:00.000Z", localDate: "2026-10-18", tzOffsetMinutes: 60, exercises: [x(), y()] });
  const fake = createWorkoutFake({ active, catalog: [bench] });
  prepareApp({ auth, fake, catalog: [bench] });
  const app = renderApp("/app/workouts");
  await screen.findByRole("heading", { name: "Workout" });
  return { fake, active, ...app };
}

/** Pick Bench Press in the Add exercise sheet. */
async function addBench(user: App["user"]) {
  await user.click(screen.getByRole("button", { name: "Add exercise" }));
  const dialog = await screen.findByRole("dialog", { name: "Add exercise" });
  await user.click(within(within(dialog).getByRole("region", { name: "All exercises" })).getByRole("button", { name: /Bench Press/ }));
}

/** A logged Squat set (the rest timer runs) and a typed Squat draft: the two things the gone path clears. */
async function draftAndRest({ user }: App) {
  await makeCurrent(user, "Squat");
  await user.click(logButton("Squat"));
  await waitFor(() => expect(localStorageAdapter().get(REST_KEY)).not.toBeNull());
  const reps = within(card("Squat")).getByLabelText("Reps");
  await user.clear(reps);
  await user.type(reps, "7");
  await waitFor(() => expect(localStorageAdapter().get(DRAFTS_KEY)).not.toBeNull());
}

const stored = () => [DRAFTS_KEY, REST_KEY].map((k) => localStorageAdapter().get(k));
const conflictKinds = () =>
  observability.track.mock.calls.filter(([name]) => name === "workout_conflict").map(([, props]) => props as unknown);
const without = (workout: WorkoutDetail, id: string): WorkoutDetail => ({ ...workout, exercises: workout.exercises.filter((e) => e.id !== id) });

/**
 * Hold the next `times` reads of `/active` before the fake sees them, until `open()`; later ones go through. A read
 * the app cancels meanwhile stays held here, unanswered (the resolver returns nothing, so MSW goes on to the fake).
 */
function holdReads(times: number) {
  const gate = deferred<void>();
  const seen = { held: 0 };
  server.use(
    http.get(`${API_BASE_URL}/v1/workouts/active`, async () => {
      seen.held += 1;
      if (seen.held > times) return undefined;
      await gate.promise;
      return undefined;
    }),
  );
  return { seen, open: () => gate.resolve() };
}
const failureText = () => screen.queryAllByText(/couldn't be saved|couldn't save/i);
const outboxHas = (id: string) => (localStorageAdapter().get(outboxKey(USER_ID)) ?? "").includes(id);
type StoredOp = { kind: string; status: string; workoutExerciseId?: string };
/** The account's stored outbox ops, oldest first (minor 1054). */
const outboxOps = () => (JSON.parse(localStorageAdapter().get(outboxKey(USER_ID)) ?? '{"ops":[]}') as { ops: StoredOp[] }).ops;

const sheet = () => within(screen.getByRole("dialog", { name: "Change time" }));
async function changeTook(user: App["user"]) {
  await user.click(changeTimeButton());
  fireEvent.change(sheet().getByLabelText("Minutes"), { target: { value: "30" } });
  await user.click(sheet().getByRole("button", { name: "Save time" }));
}

describe("BL-35 (06.1 AC24, AC25, AC29; 06.2 AC17, §6.1) — removing an exercise mid-workout keeps the workout", () => {
  it("a set write on an exercise the cache no longer has keeps the drafts, the rest timer and the screen, and says nothing", async () => {
    const app = await setup();
    const { fake, queryClient, rowId, user } = app;
    await draftAndRest(app);
    await makeCurrent(user, "Row");
    const log = logButton("Row");
    const before = stored();

    // The remove's re-read has dropped Row from the cache, and Row's Log is tapped before the screen re-renders: the
    // queued client sends it straight to REST, and the server answers 404 (the row is gone).
    fake.state.active = without(fake.state.active!, rowId);
    act(() => {
      queryClient.setQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active, (d) => (d ? without(d, rowId) : d));
      fireEvent.click(log);
    });

    await waitFor(() => expect(conflictKinds()).not.toEqual([]));
    await waitFor(() => expect(screen.queryByRole("article", { name: "Row" })).not.toBeInTheDocument());
    expect(fake.requests.some((r) => r.method === "POST" && r.path === `/v1/workout-exercises/${rowId}/sets`)).toBe(true);
    expect(stored()).toEqual(before);
    expect(screen.queryByText(/out of date|already finished/)).toBeNull();
    expect(screen.getByRole("heading", { name: "Workout" })).toBeInTheDocument();
    expect(conflictKinds()).toEqual([{ kind: "stale-target" }]);
  });

  it("Change Time's 404 while the workout is still active keeps the drafts and the rest timer", async () => {
    const app = await setup();
    const { fake, user } = app;
    await draftAndRest(app);
    const before = stored();
    fake.failNext({ method: "PATCH", path: /^\/v1\/workouts\// }, () => problemResponse(404, "not-found"));

    await changeTook(user);

    await waitFor(() => expect(conflictKinds()).not.toEqual([]));
    expect(stored()).toEqual(before);
    expect(screen.queryByText(/out of date|already finished/)).toBeNull();
    expect(screen.getByRole("heading", { name: "Workout" })).toBeInTheDocument();
    expect(conflictKinds()).toEqual([{ kind: "stale-target" }]);
  });

  it("a removed exercise's unsent set never fails and never locks Finish", async () => {
    const { fake, rowId, user } = await setup();
    const rowPosts = () => fake.requestsTo("POST", `/v1/workout-exercises/${rowId}/sets`);
    await makeCurrent(user, "Row");
    // Gym wifi: the set's first send fails and backs off (at least 800 ms), so it is still queued when Row is removed.
    fake.failNext({ method: "POST", path: /\/sets$/ }, () => problemResponse(503, "about:blank"));
    await user.click(logButton("Row"));
    await waitFor(() => expect(rowPosts()).toHaveLength(1));

    await user.click(optionsButton("Row"));
    await user.click(within(card("Row")).getByRole("button", { name: "Remove exercise" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Remove Row?" })).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByRole("article", { name: "Row" })).not.toBeInTheDocument());
    expect(rowPosts()).toHaveLength(1); // no retry slipped in before the remove
    const removedAt = fake.requests.findIndex((r) => r.method === "DELETE" && r.path === `/v1/workout-exercises/${rowId}`);
    expect(removedAt).toBeGreaterThan(-1);

    // Today the queued set is still there: Retry now sends it and the server answers 404.
    const retry = screen.queryByRole("button", { name: "Retry now" });
    if (retry !== null) await user.click(retry);

    await waitFor(() => expect(localStorageAdapter().get(outboxKey(USER_ID)) ?? "").not.toContain(rowId));
    expect(fake.requests.slice(removedAt).filter((r) => r.method === "POST" && r.path.endsWith("/sets"))).toEqual([]);
    expect(screen.queryByText(/couldn't be saved/i)).toBeNull();
    // Squat still has planned sets, so Finish is the Workout menu's End workout early; a refused row would lock it.
    await user.click(screen.getByRole("button", { name: "Workout menu" }));
    expect(screen.getByRole("button", { name: "End workout early" })).toBeEnabled();
  });

  it("offline at the check keeps the screen; a later read of no workout brings Start with the gone notice and clears drafts and rest", async () => {
    const app = await setup();
    const { fake, queryClient, user } = app;
    await draftAndRest(app);
    const before = stored();
    fake.failNext({ method: "PATCH", path: /^\/v1\/workouts\// }, () => problemResponse(404, "not-found"));
    act(() => onlineManager.setOnline(false));

    await changeTook(user);

    // Unchecked, not verified live: telemetry tells the two apart (BL-35 is still open).
    await waitFor(() => expect(conflictKinds()).toEqual([{ kind: "unchecked" }]));
    expect(stored()).toEqual(before);
    expect(screen.getByRole("heading", { name: "Workout" })).toBeInTheDocument();
    expect(screen.queryByText(/out of date|already finished/)).toBeNull();

    // The workout really was gone: the next read that lands says so, as the gone path would have.
    act(() => onlineManager.setOnline(true));
    fake.state.active = null;
    await act(() => queryClient.invalidateQueries({ queryKey: WORKOUT_KEYS.active }));
    expect(await screen.findByRole("button", { name: "Start empty workout" })).toBeInTheDocument();
    expect(await screen.findByText("That workout was already finished or removed.")).toBeInTheDocument();
    const { active: live } = app;
    await waitFor(() => {
      for (const value of stored()) expect(value ?? "").not.toContain(live.id);
    });
    expect(conflictKinds()).toEqual([{ kind: "unchecked" }, { kind: "gone" }]);
  });

  it("offline at the check, then a read that shows the same workout live, says nothing and keeps everything", async () => {
    const app = await setup();
    const { fake, queryClient, user } = app;
    await draftAndRest(app);
    const before = stored();
    fake.failNext({ method: "PATCH", path: /^\/v1\/workouts\// }, () => problemResponse(404, "not-found"));
    act(() => onlineManager.setOnline(false));
    await changeTook(user);
    await waitFor(() => expect(conflictKinds()).toEqual([{ kind: "unchecked" }]));

    act(() => onlineManager.setOnline(true));
    await act(() => queryClient.invalidateQueries({ queryKey: WORKOUT_KEYS.active }));
    await quiet();
    expect(screen.getByRole("heading", { name: "Workout" })).toBeInTheDocument();
    expect(screen.queryByText(/out of date|already finished/)).toBeNull();
    expect(stored()).toEqual(before);
    expect(conflictKinds()).toEqual([{ kind: "unchecked" }]);
  });

  it("a 404'd create for an exercise another device removed is discarded once the re-read lacks it", async () => {
    const { fake, rowId, user } = await setup();
    await makeCurrent(user, "Row");
    fake.state.active = without(fake.state.active!, rowId); // removed on another device; this tab's cache still has Row

    await user.click(logButton("Row"));

    await waitFor(() => expect(screen.queryByRole("article", { name: "Row" })).not.toBeInTheDocument());
    await waitFor(() => expect(localStorageAdapter().get(outboxKey(USER_ID)) ?? "").not.toContain(rowId));
    expect(screen.queryByText(/couldn't be saved/i)).toBeNull();
    expect(screen.getByRole("heading", { name: "Workout" })).toBeInTheDocument();
  });

  it("…kept failed when the exercise is still there (06.4 AC10)", async () => {
    const { fake, rowId, user } = await setup();
    const row = within(card("Row"));
    await user.click(row.getByRole("button", { name: /40 kg × 8/ }));
    const sheet = screen.getByRole("dialog", { name: /Set 1/ });
    await user.type(within(sheet).getByLabelText("Reps"), "{Control>}a{/Control}9");
    fake.failNext({ method: "PATCH", path: /\/v1\/sets\// }, () => problemResponse(404, "not-found"));
    const reads = () => fake.countOf("GET", "/v1/workouts/active");
    const before = reads();

    await user.click(within(sheet).getByRole("button", { name: "Save" }));

    expect(await row.findByText("Couldn't save")).toBeInTheDocument();
    await waitFor(() => expect(reads() - before).toBe(1));
    await quiet();
    expect(row.getByText("Couldn't save")).toBeInTheDocument();
    expect(localStorageAdapter().get(outboxKey(USER_ID)) ?? "").toContain(rowId);
  });

  it("while a finish waits, a 404'd set of an exercise the re-read lacks stays failed and shown (06.7 AC6)", async () => {
    const { fake, queryClient, rowId, user } = await setup();
    await makeCurrent(user, "Row");
    online.set(false);
    fake.setOffline(true);
    window.dispatchEvent(new Event("offline"));
    await user.click(logButton("Row"));
    await waitFor(() => expect(outboxOps().some((o) => o.kind === "create")).toBe(true));
    await user.click(screen.getByRole("button", { name: "Workout menu" }));
    await user.click(screen.getByRole("button", { name: "End workout early" }));
    await user.click(within(screen.getByRole("dialog", { name: "End workout early?" })).getByRole("button", { name: "End workout" }));
    await waitFor(() => expect(outboxOps().some((o) => o.kind === "finish")).toBe(true));

    // Row was removed on another device: the server and the provider's 404 re-read both lack it.
    fake.state.active = without(fake.state.active!, rowId);
    // The tap moved to the summary, so no screen observes /active: put the re-read's answer in the cache directly.
    queryClient.setQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active, fake.state.active);
    online.set(true);
    fake.setOffline(false);
    window.dispatchEvent(new Event("online"));

    await waitFor(() => expect(outboxOps().find((o) => o.kind === "finish")?.status).toBe("failed"));
    await quiet();
    expect(outboxOps().find((o) => o.kind === "create")).toMatchObject({ status: "failed", workoutExerciseId: rowId });
  });

  it("a workout that really is gone still hands back", async () => {
    const app = await setup();
    const { fake, active, user } = app;
    await draftAndRest(app);
    fake.failNext({ method: "PATCH", path: /^\/v1\/workouts\// }, () => {
      fake.state.active = null;
      return problemResponse(404, "not-found");
    });

    await changeTook(user);

    expect(await screen.findByRole("button", { name: "Start empty workout" })).toBeInTheDocument();
    for (const value of stored()) expect(value ?? "").not.toContain(active.id);
    expect(conflictKinds()).toEqual([{ kind: "gone" }]);
  });
});

describe("#411 — the 404 check decides on a read that came from the server", () => {
  it("a set landing while the 404 check's read is out still discards the removed exercise's set", async () => {
    const { fake, rowId, user } = await setup();
    await makeCurrent(user, "Row");
    fake.state.active = without(fake.state.active!, rowId); // removed on another device; this tab's cache still has Row
    const reads = holdReads(1);
    try {
      await user.click(logButton("Row")); // 404: the check's read goes out and is held
      await waitFor(() => expect(reads.seen.held).toBe(1));

      await makeCurrent(user, "Squat");
      await user.click(logButton("Squat")); // lands: its write cancels the held read and writes the cache, then reads again
      await waitFor(() => expect(screen.queryByRole("article", { name: "Row" })).not.toBeInTheDocument());
      // minor 1054: the write's re-read has gone past the one held read, and the outbox is empty
      await waitFor(() => {
        expect(reads.seen.held).toBeGreaterThan(1);
        expect(outboxOps()).toEqual([]);
      });

      expect(outboxHas(rowId)).toBe(false);
      expect(failureText()).toEqual([]);
      // Squat still has planned sets, so Finish is the Workout menu's End workout early; a refused row would lock it.
      await user.click(screen.getByRole("button", { name: "Workout menu" }));
      expect(screen.getByRole("button", { name: "End workout early" })).toBeEnabled();
    } finally {
      reads.open();
    }
  });
});

describe("#412 — a set logged on a just-removed exercise", () => {
  it("a set logged on the removed card before any read lands never shows as failed", async () => {
    const { fake, rowId, user } = await setup();
    await makeCurrent(user, "Row");
    await user.click(optionsButton("Row"));
    await user.click(within(card("Row")).getByRole("button", { name: "Remove exercise" }));
    const reads = holdReads(99); // gym wifi: no read of the workout lands while the lifter keeps tapping
    try {
      await user.click(within(await screen.findByRole("dialog", { name: "Remove Row?" })).getByRole("button", { name: "Remove" }));
      await waitFor(() => expect(reads.seen.held).toBeGreaterThan(0)); // the remove's re-read is out
      expect(fake.countOf("DELETE", `/v1/workout-exercises/${rowId}`)).toBe(1);

      await user.click(logButton("Row")); // the card is still drawn until that read lands
      await waitFor(() => expect(fake.countOf("POST", `/v1/workout-exercises/${rowId}/sets`)).toBe(1));
      // minor 1054: the removed card's set was discarded, not marked failed (a failed op stays in the outbox); every
      // read is held here, so the re-read can't be waited on
      await waitFor(() => expect(outboxOps()).toEqual([]));

      expect(failureText()).toEqual([]);
      expect(outboxHas(rowId)).toBe(false);
    } finally {
      reads.open();
    }
  });
});

// Minor 979 (plan Note 2): the gone function is one for the screen's life, so each caller names its render's workout.
describe("minor 979 — a gone call acts for the workout its caller belongs to", () => {
  it("minor 979: W's Remove answered 409 workout-finished after the screen swapped to B leaves B's drafts, rest timer and screen alone", async () => {
    const app = await setup();
    const { fake, user, queryClient, active } = app;
    const gate = deferred<void>();
    server.use(
      http.delete(`${API_BASE_URL}/v1/workout-exercises/:id`, async () => {
        await gate.promise;
        return problemResponse(409, "workout-finished");
      }),
    );
    await user.click(optionsButton("Row"));
    await user.click(within(card("Row")).getByRole("button", { name: "Remove exercise" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Remove Row?" })).getByRole("button", { name: "Remove" }));

    // The swap: /active now answers B, drawn by the same ActiveSession (no remount).
    const b = makeWorkoutDetail({ startedAt: "2026-10-18T09:05:00.000Z", localDate: "2026-10-18", tzOffsetMinutes: 60, exercises: [x()] });
    expect(b.id).not.toBe(active.id);
    fake.state.active = b;
    await act(() => queryClient.refetchQueries({ queryKey: WORKOUT_KEYS.active }));
    await waitFor(() => expect(screen.queryByRole("article", { name: "Row" })).not.toBeInTheDocument());
    expect(card("Squat")).toBeInTheDocument();

    await draftAndRest(app);
    const before = stored();
    observability.track.mockClear();

    gate.resolve();
    await quiet();

    expect(stored()).toEqual(before);
    expect(conflictKinds()).toEqual([]);
    expect(screen.getByRole("heading", { name: "Workout" })).toBeInTheDocument();
    expect(card("Squat")).toBeInTheDocument();
    expect(screen.queryByText(/already finished/)).toBeNull();
  });
});

describe("minor 1213 — an unconfirmed add's banner stays on its own workout", () => {
  const UNCONFIRMED = /Couldn't confirm that exercise was added/;

  async function addHeldThenFailing(app: Pick<App, "user">) {
    const gate = deferred<void>();
    server.use(
      http.post(`${API_BASE_URL}/v1/workouts/:id/exercises`, async () => {
        await gate.promise;
        return problemResponse(500, "about:blank");
      }),
    );
    await addBench(app.user);
    return gate;
  }

  it("minor 1213: W's add fails after the screen swapped to B: no banner on B", async () => {
    const app = await setupWithBench();
    const { fake, queryClient, active } = app;
    const gate = await addHeldThenFailing(app);

    const b = makeWorkoutDetail({ startedAt: "2026-10-18T09:05:00.000Z", localDate: "2026-10-18", tzOffsetMinutes: 60, exercises: [x()] });
    expect(b.id).not.toBe(active.id);
    fake.state.active = b;
    await act(() => queryClient.refetchQueries({ queryKey: WORKOUT_KEYS.active }));
    await waitFor(() => expect(screen.queryByRole("article", { name: "Row" })).not.toBeInTheDocument());

    gate.resolve();
    await quiet();

    expect(screen.queryByText(UNCONFIRMED)).toBeNull();
    expect(card("Squat")).toBeInTheDocument();
  });

  it("minor 1213: with no swap, the same failure still says it couldn't confirm", async () => {
    const app = await setupWithBench();
    const gate = await addHeldThenFailing(app);
    gate.resolve();
    expect(await screen.findByText(UNCONFIRMED)).toBeInTheDocument();
  });
});

const GONE_TEXT = "That workout was already finished or removed.";
/** Another workout, as another device would start it: Squat only. */
const another = () =>
  makeWorkoutDetail({ startedAt: "2026-10-18T09:05:00.000Z", localDate: "2026-10-18", tzOffsetMinutes: 60, exercises: [x()] });
const SECTION_PATH = /^\/v1\/workout-sections\/[^/]+$/;
/** `/active` answers 500 until `heal()`. */
function failReads() {
  const reads = { failing: true, seen: 0 };
  server.use(
    http.get(`${API_BASE_URL}/v1/workouts/active`, () => {
      if (!reads.failing) return undefined;
      reads.seen += 1;
      return problemResponse(500, "about:blank");
    }),
  );
  return { reads, heal: () => (reads.failing = false) };
}
/** A live workout whose Squat sits in one section, "Main". */
async function setupWithSection() {
  const active = makeWorkoutDetail({
    startedAt: "2026-10-18T09:05:00.000Z",
    localDate: "2026-10-18",
    tzOffsetMinutes: 60,
    sections: [{ name: "Main" }],
    exercises: [{ ...x(), sectionIndex: 0 }, { ...y(), sectionIndex: 0 }],
  });
  const fake = createWorkoutFake({ active });
  prepareApp({ auth, fake });
  const app = renderApp("/app/workouts");
  await screen.findByRole("heading", { name: "Workout" });
  return { fake, active, rowId: active.exercises[1]!.id, ...app };
}
async function renameSection(user: App["user"]) {
  await user.click(screen.getByRole("button", { name: "Edit section Main" }));
  const dialog = within(screen.getByRole("dialog", { name: "Edit section" }));
  await user.type(dialog.getByLabelText("Name"), "!");
  await user.click(dialog.getByRole("button", { name: "Save" }));
}

describe("minor 1265 — only a landed re-read confirms a workout gone", () => {
  it("an add's 404 whose re-read fails, with no workout cached any more: nothing cleared or said until a read lands", async () => {
    const app = await setupWithBench();
    const { fake, queryClient, user } = app;
    await draftAndRest({ ...app, rowId: app.active.exercises[1]!.id });
    const before = stored();
    const gate = deferred<void>();
    server.use(
      http.post(`${API_BASE_URL}/v1/workouts/:id/exercises`, async () => {
        await gate.promise;
        return problemResponse(404, "not-found");
      }),
    );
    await addBench(user);

    fake.state.active = null;
    await act(() => queryClient.refetchQueries({ queryKey: WORKOUT_KEYS.active }));
    await screen.findByRole("heading", { name: "Start a workout" });

    const { reads, heal } = failReads();
    observability.track.mockClear();
    gate.resolve();
    await quiet();
    expect(reads.seen).toBeGreaterThan(0);
    expect(screen.queryByText(GONE_TEXT)).toBeNull();
    expect(stored()).toEqual(before);
    expect(conflictKinds()).toEqual([{ kind: "unchecked" }]);

    heal();
    await act(() => queryClient.refetchQueries({ queryKey: WORKOUT_KEYS.active }));
    expect(await screen.findByText(GONE_TEXT)).toBeInTheDocument();
    expect(stored()).toEqual([null, null]);
  });

  it("minor 1338: with the device clock set back, the read that lands still settles the suspect", async () => {
    const app = await setupWithBench();
    const { fake, queryClient, user } = app;
    await draftAndRest({ ...app, rowId: app.active.exercises[1]!.id });
    const before = stored();
    const gate = deferred<void>();
    server.use(
      http.post(`${API_BASE_URL}/v1/workouts/:id/exercises`, async () => {
        await gate.promise;
        return problemResponse(404, "not-found");
      }),
    );
    await addBench(user);

    fake.state.active = null;
    await act(() => queryClient.refetchQueries({ queryKey: WORKOUT_KEYS.active }));
    await screen.findByRole("heading", { name: "Start a workout" });

    const { heal } = failReads();
    gate.resolve();
    await quiet();
    expect(screen.queryByText(GONE_TEXT)).toBeNull();
    expect(stored()).toEqual(before);

    // The clock goes back a minute (a phone set by hand, or a network time correction): the read lands stamped earlier.
    vi.setSystemTime(Date.now() - 60_000);
    heal();
    await act(() => queryClient.refetchQueries({ queryKey: WORKOUT_KEYS.active }));
    expect(await screen.findByText(GONE_TEXT)).toBeInTheDocument();
    expect(stored()).toEqual([null, null]);
  });

  it("Review focus 2: a section 404 whose re-read fails keeps the workout and says the section is gone", async () => {
    const app = await setupWithSection();
    await draftAndRest(app);
    const before = stored();
    app.fake.failNext({ method: "PATCH", path: SECTION_PATH }, () => problemResponse(404, "not-found"));
    const { reads } = failReads();
    await renameSection(app.user);
    expect(await screen.findByText(SECTION_COPY.sectionGone)).toBeInTheDocument();
    expect(reads.seen).toBeGreaterThan(0);
    expect(stored()).toEqual(before);
    expect(card("Squat")).toBeInTheDocument();
    expect(screen.queryByText(GONE_TEXT)).toBeNull();
  });
});

describe("minor 1294 — a gone path decided on its own re-read acts before the next workout is drawn", () => {
  async function expectHandedBack() {
    expect(await screen.findByText(GONE_TEXT)).toBeInTheDocument();
    expect(stored()).toEqual([null, null]);
    expect(conflictKinds()).toEqual([{ kind: "gone" }]);
    expect(card("Squat")).toBeInTheDocument();
    expect(screen.queryByRole("article", { name: "Row" })).not.toBeInTheDocument();
  }

  it("minor 1294: an add's 404, and the re-read brings another workout", async () => {
    const app = await setupWithBench();
    await draftAndRest({ ...app, rowId: app.active.exercises[1]!.id });
    app.fake.failNext({ method: "POST", path: /^\/v1\/workouts\/[^/]+\/exercises$/ }, () => {
      app.fake.state.active = another();
      return problemResponse(404, "not-found");
    });
    observability.track.mockClear();
    await addBench(app.user);
    await expectHandedBack();
  });

  it("minor 1294: a section edit's 404, and the re-read brings another workout", async () => {
    const app = await setupWithSection();
    await draftAndRest(app);
    app.fake.failNext({ method: "PATCH", path: SECTION_PATH }, () => {
      app.fake.state.active = another();
      return problemResponse(404, "not-found");
    });
    observability.track.mockClear();
    await renameSection(app.user);
    await expectHandedBack();
  });
});
