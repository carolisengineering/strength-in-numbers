import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { API_BASE_URL } from "../../../test/catalogHarness";
import { exerciseId, makeExercise } from "../../../test/catalogFixtures";
import { server } from "../../../test/msw/server";
import { makeSet, makeWorkoutDetail, type ExerciseSpec } from "../../../test/workoutFixtures";
import { createWorkoutFake, problemResponse, type WorkoutFake } from "../../../test/workoutFake";
import { cleanupApp, deferred, prepareApp, renderApp } from "../../../test/workoutHarness";
import { card, cardNames, editDoneButton, optionsButton } from "../../../test/sessionHelpers";
import { REGROUP_SAVE_LIMIT_MS } from "../regroupQueue";
import { EDIT_COPY } from "./editCopy";
import { auth } from "../../../test/authStub";
import { observability } from "../../../test/observabilityStub";

const row = makeExercise({ id: exerciseId(1), name: "Row", modality: "weight_reps" });
const retired = makeExercise({ id: exerciseId(2), name: "Old Lift", modality: "weight_reps", isActive: false });

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanupApp();
});

type Fake = WorkoutFake;

const lift = (name: string, sets = 1, extra: Partial<ExerciseSpec> = {}): ExerciseSpec => ({
  modality: "weight_reps",
  name,
  sets: Array.from({ length: sets }, (_, i) => makeSet({ setNumber: i + 1, weight: 60, reps: 8 })),
  ...extra,
});

async function open(exercises: ExerciseSpec[]) {
  const workout = makeWorkoutDetail({ endedAt: "2026-10-02T11:00:00.000Z", exercises });
  const fake = createWorkoutFake({ finished: [workout], catalog: [row, retired] });
  prepareApp({ auth, fake, catalog: [row, retired] });
  const app = renderApp(`/app/history/${workout.id}/edit`);
  await screen.findByRole("heading", { level: 1, name: "Edit workout" });
  return { fake, workout, ...app };
}
const writes = (fake: Fake) => fake.requests.filter((r) => r.method !== "GET");
const detailReads = (fake: Fake, id: string) => fake.countOf("GET", `/v1/workouts/${id}`);

async function pick(user: Awaited<ReturnType<typeof open>>["user"], name: RegExp) {
  await user.click(screen.getByRole("button", { name: "Add exercise" }));
  const dialog = await screen.findByRole("dialog", { name: "Add exercise" });
  await user.click(within(within(dialog).getByRole("region", { name: "All exercises" })).getByRole("button", { name }));
}

describe("18.0 AC9 — add an exercise", () => {
  it("from the end of the list: POST, a placeholder while held, then the new card last, loose, scrolled into view", async () => {
    const { fake, workout, user } = await open([lift("Bench Press")]);
    const held = deferred<void>();
    fake.failNext({ method: "POST", path: /\/exercises$/ }, (async () => {
      await held.promise;
      return problemResponse(500, "about:blank");
    }) as unknown as () => Response);
    await pick(user, /^Row/);
    expect(await screen.findByText("Adding Row…")).toBeInTheDocument();
    expect(editDoneButton()).toBeDisabled();
    held.resolve();
    expect(await screen.findByText(EDIT_COPY.unconfirmed)).toBeInTheDocument();
    expect(writes(fake).map((r) => r.path)).toEqual([`/v1/workouts/${workout.id}/exercises`]);

    await pick(user, /^Row/);
    await waitFor(() => expect(cardNames()).toEqual(["Bench Press", "Row"]));
    expect(within(card("Row")).queryByText(/^\d+ × \d+/)).toBeNull(); // no target line (loose, no plan)
    expect(within(card("Row")).queryAllByRole("listitem")).toEqual([]);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    expect(screen.getByTestId("edit-announcement")).toHaveTextContent("Exercise added: Row");
  });

  it("an empty finished workout shows the hint and only Add exercise", async () => {
    await open([]);
    expect(screen.getByText("Add your first exercise")).toBeInTheDocument();
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.getByRole("button", { name: "Add exercise" })).toBeInTheDocument();
  });

  it("offline: the banner shows the offline copy with no Try again", async () => {
    const { fake, user } = await open([lift("Bench Press")]);
    fake.failNext({ method: "POST", path: /\/exercises$/ }, () => HttpResponse.error());
    await pick(user, /^Row/);
    expect(await screen.findByText(EDIT_COPY.offline)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("409 exercise-retired shows the retired copy", async () => {
    const { fake, user } = await open([lift("Bench Press")]);
    fake.failNext({ method: "POST", path: /\/exercises$/ }, () => problemResponse(409, "exercise-retired"));
    await pick(user, /^Row/);
    expect(await screen.findByText(EDIT_COPY.retired)).toBeInTheDocument();
  });
});

describe("18.0 AC10 — remove an exercise", () => {
  it("with no sets: removed at once; the detail is re-read and Exercise removed is announced", async () => {
    const { fake, workout, user } = await open([lift("Bench Press"), lift("Row", 0)]);
    await user.click(optionsButton("Row"));
    await user.click(within(card("Row")).getByRole("button", { name: "Remove exercise" }));
    await waitFor(() => expect(cardNames()).toEqual(["Bench Press"]));
    expect(writes(fake).map((r) => r.method)).toEqual(["DELETE"]);
    expect(detailReads(fake, workout.id)).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId("edit-announcement")).toHaveTextContent("Exercise removed");
  });

  it("with sets: the confirm names the set count; Remove deletes", async () => {
    const { user } = await open([lift("Bench Press", 2), lift("Row")]);
    await user.click(optionsButton("Bench Press"));
    await user.click(within(card("Bench Press")).getByRole("button", { name: "Remove exercise" }));
    const dialog = screen.getByRole("dialog", { name: "Remove Bench Press?" });
    expect(dialog).toHaveTextContent("2 sets will be deleted.");
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(cardNames()).toEqual(["Row"]));
  });

  it("minor 919: Remove closes the dialog at once, with the DELETE still out", async () => {
    const { user } = await open([lift("Bench Press", 2), lift("Row")]);
    const gate = deferred<void>();
    let sent = 0;
    server.use(
      http.delete(`${API_BASE_URL}/v1/workout-exercises/:id`, async () => {
        sent += 1;
        await gate.promise;
        return undefined;
      }),
    );
    await user.click(optionsButton("Bench Press"));
    await user.click(within(card("Bench Press")).getByRole("button", { name: "Remove exercise" }));
    await user.click(within(screen.getByRole("dialog", { name: "Remove Bench Press?" })).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(sent).toBe(1));

    expect(screen.queryByRole("dialog", { name: "Remove Bench Press?" })).toBeNull();

    gate.resolve();
    await waitFor(() => expect(cardNames()).toEqual(["Row"]));
  });

  it("a 404 is done; a 500 shows the banner with Try again, which re-sends", async () => {
    const { fake, user } = await open([lift("Bench Press"), lift("Row", 0), lift("Dips", 0)]);
    fake.failNext({ method: "DELETE", path: /\/workout-exercises\// }, () => problemResponse(404, "not-found"));
    await user.click(optionsButton("Row"));
    await user.click(within(card("Row")).getByRole("button", { name: "Remove exercise" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    fake.failNext({ method: "DELETE", path: /\/workout-exercises\// }, () => problemResponse(500, "about:blank"));
    await user.click(optionsButton("Dips"));
    await user.click(within(card("Dips")).getByRole("button", { name: "Remove exercise" }));
    expect(await screen.findByText(EDIT_COPY.retry["remove-exercise"])).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(cardNames()).not.toContain("Dips"));
  });
});

describe("18.0 AC18 — removing the last exercise with sets", () => {
  it("409 workout-would-be-empty opens the last-set dialog; the card is unchanged", async () => {
    const { user } = await open([lift("Bench Press", 2)]);
    await user.click(optionsButton("Bench Press"));
    await user.click(within(card("Bench Press")).getByRole("button", { name: "Remove exercise" }));
    await user.click(within(screen.getByRole("dialog", { name: "Remove Bench Press?" })).getByRole("button", { name: "Remove" }));
    expect(await screen.findByRole("dialog", { name: EDIT_COPY.lastSet.title })).toBeInTheDocument();
    expect(cardNames()).toEqual(["Bench Press"]);
  });
});

describe("18.0 AC11 — move and link", () => {
  it("Move down sends one PATCH { position }; a link toggle sends the plan then one re-read; telemetry is the edit event", async () => {
    const { fake, workout, user } = await open([lift("Bench Press"), lift("Row"), lift("Dips")]);
    await user.click(optionsButton("Bench Press"));
    await user.click(within(card("Bench Press")).getByRole("button", { name: "Move down" }));
    await waitFor(() => expect(cardNames()).toEqual(["Row", "Bench Press", "Dips"]));
    expect(writes(fake).map((r) => r.body)).toEqual([{ position: 1 }]);
    const reads = detailReads(fake, workout.id);
    await user.click(screen.getByRole("button", { name: "Superset Row with Bench Press" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Superset Row with Bench Press" })).toHaveAttribute("aria-pressed", "true"));
    expect(writes(fake).slice(1).map((r) => r.body)).toEqual([{ supersetGroup: 1 }, { supersetGroup: 1 }]);
    expect(detailReads(fake, workout.id)).toBe(reads + 1);
    const edits = observability.track.mock.calls.filter(([name]) => name === "workout_edit").map(([, props]) => props);
    expect(edits).toEqual([{ edit: "exercise_moved" }, { edit: "exercise_regrouped" }]);
    expect(observability.track.mock.calls.some(([name]) => name === "exercise_moved")).toBe(false);
  });

  it("17.13 AC14 — a section-free workout says First exercise / Last exercise at its edges", async () => {
    const { user } = await open([lift("Bench Press"), lift("Row")]);
    await user.click(optionsButton("Bench Press"));
    expect(within(card("Bench Press")).getByRole("button", { name: "Move up" })).toHaveAccessibleDescription("First exercise");
    await user.click(optionsButton("Row"));
    expect(within(card("Row")).getByRole("button", { name: "Move down" })).toHaveAccessibleDescription("Last exercise");
  });

  it("final review I-1 — a loose run above the first section never says Last exercise", async () => {
    const workout = makeWorkoutDetail({
      endedAt: "2026-10-02T11:00:00.000Z",
      sections: [{ name: "Main" }],
      exercises: [lift("Warm-up row", 1), lift("Bench Press", 1, { sectionIndex: 0 })],
    });
    prepareApp({ auth, fake: createWorkoutFake({ finished: [workout] }) });
    const { user } = renderApp(`/app/history/${workout.id}/edit`);
    await screen.findByRole("heading", { level: 1, name: "Edit workout" });
    await user.click(optionsButton("Warm-up row"));
    const down = within(card("Warm-up row")).getByRole("button", { name: "Move down" });
    expect(down).toBeDisabled();
    expect(down).not.toHaveAccessibleDescription();
    expect(within(card("Warm-up row")).getByRole("button", { name: "Move up" })).toHaveAccessibleDescription("First exercise");
  });

  it("a section edge shows its reason", async () => {
    const workout = makeWorkoutDetail({
      endedAt: "2026-10-02T11:00:00.000Z",
      sections: [{ name: "Main" }],
      exercises: [lift("Bench Press", 1, { sectionIndex: 0 }), lift("Row", 1, { sectionIndex: 0 })],
    });
    const fake = createWorkoutFake({ finished: [workout] });
    prepareApp({ auth, fake });
    const { user } = renderApp(`/app/history/${workout.id}/edit`);
    await screen.findByRole("heading", { level: 1, name: "Edit workout" });
    await user.click(optionsButton("Bench Press"));
    expect(within(card("Bench Press")).getByRole("button", { name: "Move up" })).toHaveAccessibleDescription("First exercise in this section");
  });

  it("a failed second PATCH of a plan: later PATCHes unsent, one re-read, the superset banner with no Try again", async () => {
    const { fake, workout, user } = await open([lift("Bench Press"), lift("Row"), lift("Dips")]);
    fake.failNext({ method: "PATCH", path: /\/workout-exercises\// }, () => problemResponse(500, "about:blank"), 1, 1);
    const reads = detailReads(fake, workout.id);
    await user.click(screen.getByRole("button", { name: "Superset Bench Press with Row" }));
    expect(await screen.findByText(EDIT_COPY.retry.regroup)).toBeInTheDocument();
    expect(writes(fake)).toHaveLength(2);
    expect(detailReads(fake, workout.id)).toBe(reads + 1);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("a failed single move offers Try again, which re-sends the same absolute position", async () => {
    const { fake, user } = await open([lift("Bench Press"), lift("Row")]);
    fake.failNext({ method: "PATCH", path: /\/workout-exercises\// }, () => problemResponse(500, "about:blank"));
    await user.click(optionsButton("Bench Press"));
    await user.click(within(card("Bench Press")).getByRole("button", { name: "Move down" }));
    expect(await screen.findByText(EDIT_COPY.retry["move-exercise"])).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(cardNames()).toEqual(["Row", "Bench Press"]));
    expect(writes(fake).map((r) => r.body)).toEqual([{ position: 1 }, { position: 1 }]);
  });

  it("Review Focus 4: two Bench Press cards — Remove on the second deletes the second", async () => {
    const { fake, workout, user } = await open([lift("Bench Press"), lift("Bench Press", 0)]);
    const buttons = screen.getAllByRole("button", { name: "Options for Bench Press" });
    await user.click(buttons[1]!);
    await user.click(screen.getByRole("button", { name: "Remove exercise" }));
    await waitFor(() => expect(writes(fake)).toHaveLength(1));
    expect(writes(fake)[0]!.path).toBe(`/v1/workout-exercises/${workout.exercises[1]!.id}`);
  });
});

/** Every exercise PATCH waits here before the fake sees it (the resolver returns nothing, so MSW goes on to the fake). */
function holdPatches() {
  const gate = deferred<void>();
  const seen = { sent: 0 };
  server.use(
    http.patch(`${API_BASE_URL}/v1/workout-exercises/:id`, async () => {
      seen.sent += 1;
      await gate.promise;
      return undefined;
    }),
  );
  return { seen, open: () => gate.resolve() };
}
const edits = () => observability.track.mock.calls.filter(([name]) => name === "workout_edit").map(([, props]) => props);
const refreshedProgress = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.filter(([filters]) => JSON.stringify((filters as { queryKey?: unknown } | undefined)?.queryKey) === JSON.stringify(["progress"])).length;
const moveDown = (name: string) => within(card(name)).getByRole("button", { name: "Move down" });

describe("10.8 AC9 — the edit screen redraws at once and refreshes after the drain", () => {
  it("the order changes while the PATCH is held; the History, Progress and records refresh runs only once it answered", async () => {
    const { fake, queryClient, user } = await open([lift("Bench Press"), lift("Row"), lift("Dips")]);
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const hold = holdPatches();
    await user.click(optionsButton("Bench Press"));
    await user.click(moveDown("Bench Press"));

    await waitFor(() => expect(cardNames()).toEqual(["Row", "Bench Press", "Dips"]));
    expect(hold.seen.sent).toBe(1);
    expect(writes(fake)).toEqual([]);
    expect(edits()).toEqual([]);
    expect(refreshedProgress(invalidate)).toBe(0);
    // AC8 on this screen: Move and the link toggles stay live; Done, Add and Remove wait.
    expect(moveDown("Bench Press")).toBeEnabled();
    expect(screen.getByRole("button", { name: "Superset Row with Bench Press" })).toBeEnabled();
    expect(editDoneButton()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add exercise" })).toBeDisabled();
    expect(within(card("Bench Press")).getByRole("button", { name: "Remove exercise" })).toBeDisabled();

    hold.open();
    await waitFor(() => expect(editDoneButton()).toBeEnabled());
    expect(writes(fake).map((r) => r.body)).toEqual([{ position: 1 }]);
    expect(edits()).toEqual([{ edit: "exercise_moved" }]);
    expect(refreshedProgress(invalidate)).toBe(1);
    expect(cardNames()).toEqual(["Row", "Bench Press", "Dips"]);
  });

  it("two quick moves: both redraw at once and are sent in order", async () => {
    const { fake, user } = await open([lift("Bench Press"), lift("Row"), lift("Dips")]);
    const hold = holdPatches();
    await user.click(optionsButton("Bench Press"));
    await user.click(moveDown("Bench Press"));
    await user.click(moveDown("Bench Press"));
    await waitFor(() => expect(cardNames()).toEqual(["Row", "Dips", "Bench Press"]));
    hold.open();
    await waitFor(() => expect(editDoneButton()).toBeEnabled());
    expect(writes(fake).map((r) => r.body)).toEqual([{ position: 1 }, { position: 2 }]);
  });
});

describe("10.8 AC12, minor 837 — the edit refresh still runs when a later change fails", () => {
  it("the first move saved: one workout_edit and one refresh; the second is taken back and the banner shows", async () => {
    const { fake, queryClient, user } = await open([lift("Bench Press"), lift("Row"), lift("Dips"), lift("Curl")]);
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const hold = holdPatches();
    fake.failNext({ method: "PATCH", path: /workout-exercises/ }, () => problemResponse(500, "about:blank"), 1, 1);
    await user.click(optionsButton("Bench Press"));
    await user.click(moveDown("Bench Press"));
    await user.click(moveDown("Bench Press"));
    await user.click(moveDown("Bench Press"));
    await waitFor(() => expect(cardNames()).toEqual(["Row", "Dips", "Curl", "Bench Press"]));

    hold.open();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't move that exercise — try again");
    expect(within(alert).queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    await waitFor(() => expect(cardNames()).toEqual(["Row", "Bench Press", "Dips", "Curl"]));
    expect(hold.seen.sent).toBe(2);
    expect(edits()).toEqual([{ edit: "exercise_moved" }]);
    expect(refreshedProgress(invalidate)).toBe(1);
  });
});

describe("minor 1073 — the edit screen's Move timeout", () => {
  it("minor 1073: a Move whose PATCH never answers shows the timeout banner at the limit", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    let hold: ReturnType<typeof holdPatches> | undefined;
    try {
      const { user } = await open([lift("Bench Press"), lift("Row"), lift("Dips")]);
      hold = holdPatches();
      await user.click(optionsButton("Bench Press"));
      await user.click(moveDown("Bench Press"));
      await waitFor(() => expect(cardNames()).toEqual(["Row", "Bench Press", "Dips"]));

      await act(() => vi.advanceTimersByTimeAsync(REGROUP_SAVE_LIMIT_MS));

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(/That took too long/);
      expect(alert).not.toHaveTextContent("Request ID");
      await waitFor(() => expect(cardNames()).toEqual(["Bench Press", "Row", "Dips"]));
      await waitFor(() => expect(editDoneButton()).toBeEnabled());
    } finally {
      hold?.open();
      vi.useRealTimers();
    }
  });
});

describe("10.8 AC6 — the edit screen offline", () => {
  it("no redraw, no PATCH, the offline copy at once", async () => {
    const { fake, user } = await open([lift("Bench Press"), lift("Row")]);
    await user.click(optionsButton("Bench Press"));
    onlineManager.setOnline(false);
    try {
      await user.click(moveDown("Bench Press"));
      expect(await screen.findByRole("alert")).toHaveTextContent(EDIT_COPY.offline);
      expect(cardNames()).toEqual(["Bench Press", "Row"]);
      expect(writes(fake)).toEqual([]);
    } finally {
      onlineManager.setOnline(true);
    }
  });
});

describe("10.8 AC2 — a Superset tap links the pair named on its button, or nothing (code review)", () => {
  it("a toggle tapped before a move has been drawn does not link the exercise that moved into its place", async () => {
    const { fake, workout, user } = await open([lift("Bench Press"), lift("Row"), lift("Dips")]);
    await user.click(optionsButton("Row"));
    const moveRowDown = within(card("Row")).getByRole("button", { name: "Move down" });
    const linkBenchRow = screen.getByRole("button", { name: "Superset Bench Press with Row" });
    // One task, so nothing re-renders between the taps: the cache already reads Bench Press, Dips, Row.
    act(() => {
      fireEvent.click(moveRowDown);
      fireEvent.click(linkBenchRow);
    });
    await waitFor(() => expect(editDoneButton()).toBeEnabled());
    expect(writes(fake).map((r) => r.body)).toEqual([{ position: 2 }]);
    expect(fake.state.finished.get(workout.id)!.exercises.map((e) => e.supersetGroup)).toEqual([null, null, null]);
  });
});
