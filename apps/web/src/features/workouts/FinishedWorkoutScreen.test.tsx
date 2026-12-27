import { screen, waitFor, within } from "@testing-library/react";
import { HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";

import { USER_ID } from "../../test/catalogHarness";
import { makePersonalRecord, makeSet, makeWorkoutDetail } from "../../test/workoutFixtures";
import { createWorkoutFake, problemResponse } from "../../test/workoutFake";
import { cleanupApp, prepareApp, renderApp } from "../../test/workoutHarness";
import { WORKOUT_KEYS } from "./queries";
import { auth } from "../../test/authStub";
import { observability } from "../../test/observabilityStub";
import { findDeleteDialog } from "../../test/sessionHelpers";
import { slowTestLimit } from "../../test/slowWaits";
import { holdGet, markedShown } from "../../test/screenShownHelpers";

// Minor 1253: a test here opens the delete dialog twice, each findDeleteDialog up to SLOW_WAIT_MS; the limit covers both.
vi.setConfig({ testTimeout: slowTestLimit(2) });

afterEach(() => {
  cleanupApp();
});

const finished = () =>
  makeWorkoutDetail({
    startedAt: "2026-10-02T18:02:00.000Z",
    endedAt: "2026-10-02T19:00:00.000Z",
    exercises: [
      {
        modality: "weight_reps",
        name: "Barbell bench press",
        sets: [makeSet({ setNumber: 1, weight: 60, reps: 8 }), makeSet({ setNumber: 2, weight: 62.5, reps: 6, rpe: 8 })],
      },
      {
        modality: "bodyweight_reps",
        name: "Pull-up",
        sets: [makeSet({ setNumber: 1, weight: null, weightUnit: null, reps: 12 })],
      },
    ],
  });

function setup(path?: string | ((id: string) => string), options: { active?: ReturnType<typeof makeWorkoutDetail> | null } = {}) {
  const workout = finished();
  const fake = createWorkoutFake({ finished: [workout], active: options.active ?? null });
  prepareApp({ auth, fake });
  const app = renderApp(typeof path === "function" ? path(workout.id) : (path ?? `/app/workouts/${workout.id}`));
  return { fake, workout, ...app };
}

type User = ReturnType<typeof setup>["user"];

/** #107: Delete workout lives in the Workout menu at the top; open it and return the revealed button. */
async function revealDelete(user: User) {
  await user.click(screen.getByRole("button", { name: "Workout menu" }));
  return screen.getByRole("button", { name: "Delete workout" });
}

describe("#107 — Back and the Workout menu lead the summary", () => {
  it("Back to History and the Workout menu come before the heading", async () => {
    setup((id) => `/app/history/${id}`);
    const heading = await screen.findByRole("heading", { name: "Workout summary" });
    const back = screen.getByRole("link", { name: "Back to History" });
    const menu = screen.getByRole("button", { name: "Workout menu" });
    expect(back.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(menu.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("Delete workout shows only while the menu is open", async () => {
    const { user } = setup();
    await screen.findByRole("heading", { name: "Workout summary" });
    const menu = screen.getByRole("button", { name: "Workout menu" });
    expect(menu).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "Delete workout" })).toBeNull();

    await user.click(menu);
    expect(menu).toHaveAttribute("aria-expanded", "true");
    const del = screen.getByRole("button", { name: "Delete workout" });
    expect(menu.compareDocumentPosition(del) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(del.compareDocumentPosition(screen.getByRole("heading", { name: "Workout summary" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.click(menu);
    expect(menu).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "Delete workout" })).toBeNull();
  });

  it("nothing follows the last exercise: no back link or delete at the bottom", async () => {
    const { user } = setup();
    await screen.findByRole("heading", { name: "Workout summary" });
    await user.click(screen.getByRole("button", { name: "Workout menu" }));
    const last = screen.getByRole("region", { name: "Pull-up" });
    const controls = within(screen.getByRole("main")).queryAllByRole("link").concat(within(screen.getByRole("main")).queryAllByRole("button"));
    const after = controls.filter((el) => !last.contains(el) && last.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(after).toEqual([]);
  });

  it("a failed delete's notice survives closing the menu, and Delete works again after reopening", async () => {
    const { fake, user, router } = setup();
    fake.failNext({ method: "DELETE", path: /\/v1\/workouts\// }, () => HttpResponse.error());
    await screen.findByRole("heading", { name: "Workout summary" });
    await user.click(await revealDelete(user));
    await user.click(within(await findDeleteDialog()).getByRole("button", { name: "Delete" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't delete the workout — try again");

    await user.click(screen.getByRole("button", { name: "Workout menu" })); // close
    expect(screen.queryByRole("button", { name: "Delete workout" })).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't delete the workout — try again");

    await user.click(await revealDelete(user));
    await user.click(within(await findDeleteDialog()).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/app/workouts"));
  });

  it("the load-failure screen also leads with the back link", async () => {
    const { fake, workout } = setup((id) => `/app/history/${id}`);
    fake.failNext({ method: "GET", path: new RegExp(`/v1/workouts/${workout.id}$`) }, () => problemResponse(500, "about:blank"));
    await screen.findByText(/Couldn't load this workout/);
    expect(screen.getByRole("link", { name: "Back to History" })).toHaveAttribute("href", "/app/history");
  });
});

describe("AC30 — finished workout summary", () => {
  it("shows the date, duration and every exercise's sets, formatted", async () => {
    setup();

    expect(await screen.findByRole("heading", { name: "Workout summary" })).toBeInTheDocument();
    expect(screen.getByText("Fri, Oct 2")).toBeInTheDocument(); // 17.2 AC8: the minutes moved to the stats row
    expect(screen.getByText("duration").previousElementSibling).toHaveTextContent("58 min");
    const bench = screen.getByRole("region", { name: "Barbell bench press" });
    expect(within(bench).getByText("60 kg × 8")).toBeInTheDocument();
    expect(within(bench).getByText("62.5 kg × 6")).toBeInTheDocument(); // the fixture set has rpe 8: stored, never shown (17.1 AC3)
    expect(within(bench).queryByText(/@\s?8|RPE/)).toBeNull();
    expect(within(screen.getByRole("region", { name: "Pull-up" })).getByText("12 reps")).toBeInTheDocument();
  });

  it("is read-only: no input, select or textarea, and no edit affordance (amended by 18.0 AC1 and 17.6 AC22: its one edit control is Edit workout, in the Workout menu)", async () => {
    const { user } = setup();
    await screen.findByRole("heading", { name: "Workout summary" });

    const main = screen.getByRole("main");
    expect(main.querySelector("input, select, textarea")).toBeNull();
    expect(within(main).queryByRole("button", { name: /edit/i })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Workout menu" }));
    expect(within(main).getAllByRole("button", { name: /edit/i }).map((b) => b.textContent)).toEqual(["Edit workout"]);
    expect(within(main).queryByRole("button", { name: /log set|finish|add exercise/i })).not.toBeInTheDocument();
    // The sets are plain text, not tappable rows.
    expect(within(screen.getByRole("region", { name: "Barbell bench press" })).queryByRole("button")).toBeNull();
  });

  it("Back to Workouts goes to /app/workouts", async () => {
    const { user, router } = setup();
    await screen.findByRole("heading", { name: "Workout summary" });

    await user.click(screen.getByRole("link", { name: "Back to Workouts" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/app/workouts"));
  });

  it("Delete workout asks first, then deletes and returns to Workouts", async () => {
    const { fake, user, router } = setup();
    await screen.findByRole("heading", { name: "Workout summary" });

    await user.click(await revealDelete(user));
    const dialog = await findDeleteDialog();
    expect(dialog).toHaveTextContent("3 logged sets");
    expect(fake.requests.filter((r) => r.method === "DELETE")).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/app/workouts"));
    expect(fake.requests.filter((r) => r.method === "DELETE")).toHaveLength(1);
    expect(await screen.findByRole("heading", { name: "Start a workout" })).toBeInTheDocument();
    expect(observability.track).toHaveBeenCalledWith("workout_discarded", { phase: "finished", setCount: 3 });
  });

  it("a delete that answers 404 also returns to Workouts", async () => {
    const { fake, user, router } = setup();
    fake.failNext({ method: "DELETE", path: /\/v1\/workouts\// }, () => problemResponse(404, "not-found"));
    await screen.findByRole("heading", { name: "Workout summary" });

    await user.click(await revealDelete(user));
    await user.click(within(await findDeleteDialog()).getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/app/workouts"));
  });

  it("Cancel keeps the workout", async () => {
    const { fake, user } = setup();
    await screen.findByRole("heading", { name: "Workout summary" });
    await user.click(await revealDelete(user));

    await user.click(within(await findDeleteDialog()).getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog", { name: "Delete this workout?" })).not.toBeInTheDocument();
    expect(fake.requests.filter((r) => r.method === "DELETE")).toHaveLength(0);
  });

  it("a network failure on delete shows a retryable error and stays on the summary", async () => {
    const { fake, user, router } = setup();
    fake.failNext({ method: "DELETE", path: /\/v1\/workouts\// }, () => HttpResponse.error());
    await screen.findByRole("heading", { name: "Workout summary" });
    await user.click(await revealDelete(user));
    await user.click(within(await findDeleteDialog()).getByRole("button", { name: "Delete" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't delete the workout — try again");
    expect(router.state.location.pathname).toMatch(/^\/app\/workouts\/.+/);
    await user.click(within(alert).getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/app/workouts"));
  });

  it("an in-progress workout's id redirects to /app/workouts", async () => {
    const active = makeWorkoutDetail({ exercises: [{ modality: "weight_reps", name: "X" }] });
    const { router } = setup(`/app/workouts/${active.id}`, { active });

    await waitFor(() => expect(router.state.location.pathname).toBe("/app/workouts"));
    expect(await screen.findByRole("heading", { name: "Workout" })).toBeInTheDocument();
  });

  it("a fetch failure shows the in-shell notice with a working retry", async () => {
    const { fake, workout, user } = setup();
    fake.failNext({ method: "GET", path: new RegExp(`/v1/workouts/${workout.id}$`) }, () => problemResponse(500, "about:blank"));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Couldn't load this workout/);
    expect(alert).toHaveTextContent(/Request ID: /);
    expect(screen.getByTestId("app-shell")).toContainElement(alert);
    await user.click(within(alert).getByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("heading", { name: "Workout summary" })).toBeInTheDocument();
  });

  it("a 404 renders NotFound inside the shell (AC14)", async () => {
    setup("/app/workouts/00000000-0000-4000-8000-0000000000aa");

    expect(await screen.findByTestId("not-found")).toBeInTheDocument();
    expect(screen.getByTestId("app-shell")).toContainElement(screen.getByTestId("not-found"));
  });

  describe("Minor 238 — the summary uses the edit screen's gone rule", () => {
    async function shownThenRefetched(status: 404 | 500) {
      const workout = finished();
      const fake = createWorkoutFake({ finished: [workout] });
      prepareApp({ auth, fake });
      const { queryClient } = renderApp(`/app/workouts/${workout.id}`);
      expect(await screen.findByRole("heading", { name: "Workout summary" })).toBeInTheDocument();
      fake.failNext({ method: "GET", path: new RegExp(`^/v1/workouts/${workout.id}$`) }, () =>
        problemResponse(status, status === 404 ? "not-found" : "internal"),
      );
      await queryClient.refetchQueries({ queryKey: WORKOUT_KEYS.detail(workout.id) });
    }

    it("a cached workout whose refetch answers 404 is gone: NotFound", async () => {
      await shownThenRefetched(404);
      expect(await screen.findByTestId("not-found")).toBeInTheDocument();
    });

    it("a cached workout whose refetch fails otherwise keeps the summary", async () => {
      await shownThenRefetched(500);
      await waitFor(() => expect(screen.getByRole("heading", { name: "Workout summary" })).toBeInTheDocument());
      expect(screen.queryByTestId("not-found")).toBeNull();
    });
  });
});

describe("08.0 AC19 — the summary never waits on records", () => {
  it("renders the exercises while records are pending, and keeps everything usable when they fail", async () => {
    const workout = finished();
    const fake = createWorkoutFake({ finished: [workout] });
    fake.failNext({ method: "GET", path: /^\/v1\/personal-records$/ }, () => problemResponse(500, "internal"));
    prepareApp({ auth, fake });
    const { user } = renderApp(`/app/workouts/${workout.id}`);

    expect(await screen.findByRole("region", { name: "Barbell bench press" })).toBeInTheDocument();
    // Spec 17.6: a failure with nothing cached is the notice alone (no region, no heading).
    expect(await screen.findByText("Couldn't load records")).toBeInTheDocument();
    expect(await revealDelete(user)).toBeEnabled();
    expect(screen.getByRole("link", { name: "Back to Workouts" })).toHaveAttribute("href", "/app/workouts");
  });

  it("shows the records the workout holds, in the profile's unit", async () => {
    const workout = finished();
    const fake = createWorkoutFake({
      finished: [workout],
      records: [makePersonalRecord({ workoutId: workout.id, exerciseName: "Barbell bench press" })],
    });
    prepareApp({ auth, fake, unitPreference: "lb" });
    renderApp(`/app/workouts/${workout.id}`);

    const block = await screen.findByRole("region", { name: /record/i });
    expect(within(block).getByRole("heading", { level: 3, name: "Barbell bench press" })).toBeInTheDocument(); // 17.6 AC2: a lift
    expect(within(block).getByText("226 lb")).toBeInTheDocument();
    expect(within(block).getByText("220.5")).toBeInTheDocument(); // 17.6 AC5: the old value drops the shared unit
    expect(within(block).queryByText("was 220.5 lb")).toBeNull();
    // Set rows keep the unit they were entered in (Review Focus 5).
    expect(within(screen.getByRole("region", { name: "Barbell bench press" })).getByText("60 kg × 8")).toBeInTheDocument();
  });
});

describe("08.0 AC20 — the section prop", () => {
  it("from History: Back to History, and a delete lands on History", async () => {
    const { fake, workout, user, router } = setup();
    await screen.findByRole("heading", { name: "Workout summary" });
    await router.navigate(`/app/history/${workout.id}`);

    const back = await screen.findByRole("link", { name: "Back to History" });
    expect(back).toHaveAttribute("href", "/app/history");
    await user.click(await revealDelete(user));
    await user.click(within(await findDeleteDialog()).getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/app/history"));
    expect(fake.state.finished.has(workout.id)).toBe(false);
    // Review Focus 3: History refetches, so the deleted workout's row is gone.
    expect(await screen.findByText("No finished workouts yet")).toBeInTheDocument();
  });

  it("from Workouts: Back to Workouts, and a delete lands on Workouts (unchanged)", async () => {
    const { user, router } = setup();
    expect(await screen.findByRole("link", { name: "Back to Workouts" })).toHaveAttribute("href", "/app/workouts");
    await user.click(await revealDelete(user));
    await user.click(within(await findDeleteDialog()).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/app/workouts"));
  });
});

const routineWorkout = (routineName: string | null) =>
  makeWorkoutDetail({
    startedAt: "2026-10-02T18:02:00.000Z",
    endedAt: "2026-10-02T19:00:00.000Z",
    routineName,
    exercises: [
      { modality: "weight_reps", name: "Bench", supersetGroup: 4, targetSets: 4, targetRepsLow: 6, targetRepsHigh: 8, notes: "Pause the last rep", sets: [makeSet({ setNumber: 1 })] },
      { modality: "weight_reps", name: "Row", supersetGroup: 4, sets: [makeSet({ setNumber: 1 })] },
      { modality: "weight_reps", name: "Curl", supersetGroup: 9, sets: [makeSet({ setNumber: 1 })] },
    ],
  });

function setupWith(workout: ReturnType<typeof makeWorkoutDetail>, path: string) {
  const fake = createWorkoutFake({ finished: [workout] });
  prepareApp({ auth, fake });
  return renderApp(path.replace(":id", workout.id));
}

describe("10.1 AC24 — finished workout and History detail", () => {
  it.each(["/app/workouts/:id", "/app/history/:id"])("%s: target line, notes, bracket, names and From routine", async (path) => {
    setupWith(routineWorkout("Push A"), path);
    await screen.findByRole("heading", { name: "Workout summary" });
    expect(screen.getByText("From routine: Push A")).toBeInTheDocument();
    const bench = screen.getByRole("region", { name: "Bench, superset 1, 4 × 6–8" });
    expect(within(bench).getByText("4 × 6–8")).toBeInTheDocument();
    expect(within(bench).getByText("Pause the last rep")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Row, superset 1" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Curl" })).toBeInTheDocument();
    expect(Array.from(document.querySelectorAll("[data-bracket]")).map((e) => e.getAttribute("data-bracket"))).toEqual(["first", "middle", "last"]);
    expect(screen.queryByRole("button", { name: /^Superset / })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Move (up|down)/ })).not.toBeInTheDocument();
  });
  it("no From routine line when routineName is null", async () => {
    setupWith(routineWorkout(null), "/app/workouts/:id");
    await screen.findByRole("heading", { name: "Workout summary" });
    expect(screen.queryByText(/From routine/)).not.toBeInTheDocument();
  });
  it("a deleted routine still shows: the name is the snapshot", async () => {
    // The fake holds no routine at all; the workout's routineName is all there is.
    setupWith(routineWorkout("Deleted routine"), "/app/history/:id");
    expect(await screen.findByText("From routine: Deleted routine")).toBeInTheDocument();
  });
});

describe("10.1 AC18 — tolerant shapes on the finished screen", () => {
  it("a group of one and two stretches sharing a number draw no stray bracket", async () => {
    const w = makeWorkoutDetail({
      startedAt: "2026-10-02T18:02:00.000Z",
      endedAt: "2026-10-02T19:00:00.000Z",
      exercises: [
        { modality: "weight_reps", name: "A", supersetGroup: 5 },
        { modality: "weight_reps", name: "B", supersetGroup: 3 },
        { modality: "weight_reps", name: "C", supersetGroup: 3 },
        { modality: "weight_reps", name: "D" },
        { modality: "weight_reps", name: "E", supersetGroup: 3 },
        { modality: "weight_reps", name: "F", supersetGroup: 3 },
      ],
    });
    setupWith(w, "/app/workouts/:id");
    await screen.findByRole("heading", { name: "Workout summary" });
    expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-label") ?? r.textContent?.split("\n")[0])).toEqual(
      expect.arrayContaining(["B, superset 1", "C, superset 1", "E, superset 2", "F, superset 2"]),
    );
    expect(screen.getByRole("region", { name: "A" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "D" })).toBeInTheDocument();
    expect(Array.from(document.querySelectorAll("[data-bracket]")).map((e) => e.getAttribute("data-bracket"))).toEqual([
      "first", "middle", "last", "first", "middle", "last",
    ]);
  });
});

describe("17.0 AC8 — warm-up sets are marked on the summary too", () => {
  it("marks a warm-up row with data-set-type and a hidden W; working rows get an empty slot", async () => {
    const workout = makeWorkoutDetail({
      startedAt: "2026-10-02T18:02:00.000Z",
      endedAt: "2026-10-02T19:00:00.000Z",
      exercises: [
        {
          modality: "weight_reps",
          name: "Back squat",
          sets: [makeSet({ setNumber: 1, weight: 60, reps: 5, setType: "warmup" }), makeSet({ setNumber: 2, weight: 100, reps: 5 })],
        },
      ],
    });
    prepareApp({ auth, fake: createWorkoutFake({ finished: [workout], active: null }) });
    renderApp(`/app/history/${workout.id}`);

    const squat = await screen.findByRole("region", { name: "Back squat" });
    const [warm, working] = within(squat).getAllByRole("listitem");
    expect(warm).toHaveAttribute("data-set-type", "warmup");
    expect(warm!.querySelector('[aria-hidden="true"]')?.textContent).toBe("W");
    expect(warm).toHaveTextContent("(Warm-up)");
    expect(working).toHaveAttribute("data-set-type", "working");
    expect(working!.querySelector('[aria-hidden="true"]')?.textContent).toBe("");
  });
});

describe("17.6 AC1 — the records come right after the date", () => {
  it("after From routine, before the routine note, the workout notes and the stats", async () => {
    const workout = { ...routineWorkout("Push A"), routineNotes: "Keep rest short on the accessories.", notes: "Felt strong." };
    const fake = createWorkoutFake({ finished: [workout], records: [makePersonalRecord({ workoutId: workout.id, exerciseName: "Bench" })] });
    prepareApp({ auth, fake });
    renderApp(`/app/workouts/${workout.id}`);
    const records = await screen.findByRole("region", { name: "New record" });
    const follows = (a: Node, b: Node) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(follows(screen.getByText("From routine: Push A"), records)).toBe(true);
    for (const later of [screen.getByText("Keep rest short on the accessories."), screen.getByRole("region", { name: "Workout notes" }), screen.getByText("duration")]) {
      expect(follows(records, later)).toBe(true);
    }
  });
});

describe("17.6 AC15 — the same screen in History", () => {
  it.each([
    ["workouts", "New record"],
    ["history", "Record from this workout"],
  ] as const)("/app/%s/:id reads %s", async (section, name) => {
    const workout = finished();
    const fake = createWorkoutFake({ finished: [workout], records: [makePersonalRecord({ workoutId: workout.id, exerciseName: "Barbell bench press" })] });
    prepareApp({ auth, fake });
    renderApp(`/app/${section}/${workout.id}`);
    expect(await screen.findByRole("region", { name })).toBeInTheDocument();
  });
});

describe("18.0 AC1 — Edit workout on the summary", () => {
  it.each(["workouts", "history"] as const)("on /app/%s/:id: a secondary item in the Workout menu (17.6 AC22); it navigates with no request", async (section) => {
    const { fake, workout, user, router } = setup((id) => `/app/${section}/${id}`);
    await screen.findByRole("heading", { name: "Workout summary" });
    await user.click(screen.getByRole("button", { name: "Workout menu" }));
    const button = screen.getByRole("button", { name: "Edit workout" });
    expect(button).toHaveAttribute("data-variant", "secondary");
    const writes = () => fake.requests.filter((r) => r.method !== "GET").length;
    const before = writes();
    await user.click(button);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/app/${section}/${workout.id}/edit`));
    expect(writes()).toBe(before);
  });

  it("is unreachable while the workout is loading and on the load-failed state: no Workout menu to open (17.6 AC22)", async () => {
    const workout = finished();
    const fake = createWorkoutFake({ finished: [workout] });
    fake.failNext({ method: "GET", path: /^\/v1\/workouts\/[^/]+$/ }, () => problemResponse(500, "internal"));
    prepareApp({ auth, fake });
    renderApp(`/app/history/${workout.id}`);
    expect(screen.queryByRole("button", { name: "Workout menu" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit workout" })).toBeNull();
    await screen.findByText("Couldn't load this workout.");
    expect(screen.queryByRole("button", { name: "Workout menu" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit workout" })).toBeNull();
  });
});

// The browser smoke after #341: a workout logged on this device leaves its id map in the outbox file, so the delete's
// `dropWorkout` re-renders the summary (it reads the outbox since Spec 06.7 B2). That re-render must not find the
// workout's detail already gone, or it re-reads the deleted workout: a 404 in the console, and a spinner then Not
// found before the summary navigates away.
describe("a delete never re-reads the workout it deleted", () => {
  it.each(["workouts", "history"] as const)("from %s, with the workout's sets in the outbox's id map", async (section) => {
    const workout = finished();
    const fake = createWorkoutFake({ finished: [workout], active: null });
    prepareApp({ auth, fake });
    const setId = workout.exercises[0]!.sets[0]!.id;
    window.localStorage.setItem(
      `sin:workout:outbox:${USER_ID}`,
      JSON.stringify({ v: 1, userId: USER_ID, ops: [], idMap: { "c-1": { setId, workoutId: workout.id } } }),
    );
    const stored = () => window.localStorage.getItem(`sin:workout:outbox:${USER_ID}`) ?? "";
    const { user, router } = renderApp(`/app/${section}/${workout.id}`);
    await screen.findByRole("heading", { name: "Workout summary" });
    expect(stored()).toContain(workout.id);

    await user.click(await revealDelete(user));
    await user.click(within(await findDeleteDialog()).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/app/${section}`));

    const deleted = fake.requests.findIndex((r) => r.method === "DELETE");
    expect(deleted).toBeGreaterThanOrEqual(0);
    // Nothing reads the deleted workout again: not its detail, not its records (code review).
    const reread = fake.requests.slice(deleted + 1).filter((r) => `${r.path}${r.search}`.includes(workout.id));
    expect(reread).toEqual([]);
    // The outbox read the seeded id map and `dropWorkout` took the entry out, so the re-render above really happened.
    expect(stored()).not.toContain(workout.id);
  });
});

describe("13.2 AC24 — the summary marks itself shown", () => {
  it("final review 5: not for a workout still in progress, which the summary sends back to the live screen", async () => {
    const active = makeWorkoutDetail({ exercises: [{ modality: "weight_reps", name: "Barbell bench press" }] });
    prepareApp({ auth, fake: createWorkoutFake({ active }) });
    renderApp(`/app/workouts/${active.id}`);
    expect(await screen.findByRole("heading", { name: "Workout" })).toBeInTheDocument();
    expect(markedShown("finished-workout")).toBe(false);
  });

  it("only once the workout has drawn", async () => {
    const workout = finished();
    const fake = createWorkoutFake({ finished: [workout], active: null });
    prepareApp({ auth, fake });
    const held = holdGet("/v1/workouts/:id");
    renderApp(`/app/workouts/${workout.id}`);
    await waitFor(() => expect(held.reached()).toBe(true));
    expect(markedShown("finished-workout")).toBe(false);
    held.release();
    expect(await screen.findByText("Barbell bench press")).toBeInTheDocument();
    expect(markedShown("finished-workout")).toBe(true);
  });
});
