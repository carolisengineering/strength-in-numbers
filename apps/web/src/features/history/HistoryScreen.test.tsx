import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { WorkoutDetail, WorkoutSummary } from "@sin/core";
import { makePersonalRecord, makeSet, makeWorkoutDetail, type WorkoutDetailOptions } from "../../test/workoutFixtures";
import { http, HttpResponse } from "msw";
import { API_BASE_URL } from "../../test/catalogHarness";
import { server } from "../../test/msw/server";
import { createWorkoutFake, problemResponse, type WorkoutFake } from "../../test/workoutFake";
import { cleanupApp, deferred, prepareApp, renderApp } from "../../test/workoutHarness";
import { flattenHistory } from "./queries";
import { auth } from "../../test/authStub";
import { observability } from "../../test/observabilityStub";
import { holdGet, markedShown } from "../../test/screenShownHelpers";

afterEach(() => {
  cleanupApp();
});

/** Finished workouts on consecutive September days; the last is the newest. */
function finishedWorkouts(count: number, build: (i: number) => WorkoutDetailOptions = () => ({})): WorkoutDetail[] {
  return Array.from({ length: count }, (_, i) => {
    const day = String(i + 1).padStart(2, "0");
    return makeWorkoutDetail({
      startedAt: `2026-09-${day}T10:00:00.000Z`,
      endedAt: `2026-09-${day}T11:00:00.000Z`,
      localDate: `2026-09-${day}`,
      exercises: [{ modality: "weight_reps", name: "Bench Press", sets: [makeSet({ weight: 100, weightKg: 100, reps: 5 })] }],
      ...build(i),
    });
  });
}

function setup(
  finished: WorkoutDetail[],
  options: { unitPreference?: "kg" | "lb"; records?: ReturnType<typeof makePersonalRecord>[] } = {},
) {
  const fake = createWorkoutFake({ finished, records: options.records ?? [] });
  prepareApp({ auth, fake, ...(options.unitPreference ? { unitPreference: options.unitPreference } : {}) });
  return { fake, ...renderApp("/app/history") };
}

const historyGets = (fake: WorkoutFake) =>
  fake.requests.filter((r) => r.method === "GET" && r.path === "/v1/workouts");
const rows = () => within(screen.getByRole("list", { name: "Finished workouts" })).getAllByRole("link");

describe("08.0 AC9 — paging", () => {
  it("page 1 sends no cursor", async () => {
    const { fake } = setup(finishedWorkouts(2));
    await screen.findByRole("list", { name: "Finished workouts" });
    expect(historyGets(fake)[0]!.search).toBe("?limit=20");
  });

  it("rows are de-duplicated by id, first occurrence wins", () => {
    const a = { id: "a", recordCount: 0 } as WorkoutSummary;
    const b = { id: "b", recordCount: 0 } as WorkoutSummary;
    const b2 = { id: "b", recordCount: 9 } as WorkoutSummary;
    const flat = flattenHistory([
      { items: [a, b], next: "x" },
      { items: [b2], next: null },
    ]);
    expect(flat.map((w) => [w.id, w.recordCount])).toEqual([
      ["a", 0],
      ["b", 0],
    ]);
  });
});

describe("08.0 AC10 — routes and navigation", () => {
  it("/app/history renders History with its nav item current, not coming-soon", async () => {
    setup([]);
    expect(await screen.findByRole("heading", { level: 1, name: "History" })).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(within(nav).getByRole("link", { name: "History" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByTestId("coming-soon")).toBeNull();
  });

  it("/app/history/:id highlights History, not Workouts", async () => {
    const [w] = finishedWorkouts(1);
    const { router } = setup([w!]);
    await screen.findByRole("list", { name: "Finished workouts" });
    await router.navigate(`/app/history/${w!.id}`);
    await screen.findByRole("heading", { name: "Workout summary" });
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(within(nav).getByRole("link", { name: "History" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Workouts" })).not.toHaveAttribute("aria-current");

    await router.navigate("/app/exercises");
    expect(await screen.findByRole("heading", { level: 1, name: "Exercises" })).toBeInTheDocument();
  });

  it("an unfinished id under /app/history still redirects to /app/workouts", async () => {
    const active = makeWorkoutDetail();
    const fake = createWorkoutFake({ active });
    prepareApp({ auth, fake });
    const { router } = renderApp(`/app/history/${active.id}`);
    await waitFor(() => expect(router.state.location.pathname).toBe("/app/workouts"));
    expect(await screen.findByRole("heading", { name: "Workout" })).toBeInTheDocument();
  });
});

describe("08.0 AC11 — a history row", () => {
  it("shows date, names with +N, sets and volume; links to /app/history/<id>; never notes (amended by 18.0 AC56: the title is shown)", async () => {
    const [w] = finishedWorkouts(1, () => ({
      exercises: [
        {
          modality: "weight_reps",
          name: "Bench Press",
          sets: [makeSet({ weight: 100, weightKg: 100, reps: 5 }), makeSet({ setNumber: 2, weight: 100, weightKg: 100, reps: 5 })],
        },
        { modality: "bodyweight_reps", name: "Pull-up" },
        { modality: "weight_reps", name: "Dip" },
        { modality: "weight_reps", name: "Row" },
        { modality: "weight_reps", name: "Curl" },
      ],
    }));
    setup([{ ...w!, notes: "Shoulder felt tight", title: "Push day" }]);

    await screen.findByRole("list", { name: "Finished workouts" });
    const [row] = rows();
    expect(row).toHaveAttribute("href", `/app/history/${w!.id}`);
    expect(row).toHaveTextContent(/^Tue, Sep 1/);
    expect(row).toHaveTextContent("Bench Press, Pull-up, Dip +2");
    expect(row).toHaveTextContent("2 sets · 1,000 kg");
    expect(screen.queryByText(/Shoulder felt tight/)).toBeNull();
    expect(row).toHaveTextContent("Push day");
  });

  it("omits the volume and its separator when totalVolume is null; 1 set is singular", async () => {
    const [w] = finishedWorkouts(1, () => ({
      exercises: [
        {
          modality: "bodyweight_reps",
          name: "Pull-up",
          sets: [makeSet({ weight: null, weightUnit: null, weightKg: null, reps: 12 })],
        },
      ],
    }));
    setup([w!]);
    await screen.findByRole("list", { name: "Finished workouts" });
    const [row] = rows();
    expect(row).toHaveTextContent(/1 set$/);
    expect(row).not.toHaveTextContent("·");
  });
});

describe("18.0 AC56 — History shows the title", () => {
  it("a title takes the routine name's place on the first line; without one the routine name stays; notes never show", async () => {
    const ws = finishedWorkouts(2, (i) =>
      i === 0 ? { routineName: "Push Day", title: "Heavy day", notes: "Shoulder felt tight" } : { routineName: "Pull Day" },
    );
    setup(ws, { records: [makePersonalRecord({ workoutId: ws[0]!.id })] });
    await screen.findByRole("list", { name: "Finished workouts" });
    const titled = rows().find((r) => r.getAttribute("href")?.endsWith(ws[0]!.id))!;
    const plain = rows().find((r) => r.getAttribute("href")?.endsWith(ws[1]!.id))!;
    expect(titled).toHaveTextContent(/^Tue, Sep 1 · Heavy day/);
    expect(titled).not.toHaveTextContent("Push Day");
    expect(plain).toHaveTextContent(/^Wed, Sep 2 · Pull Day/);
    expect(screen.queryByText(/Shoulder felt tight/)).toBeNull();
    expect(within(titled).getByRole("img", { name: "Records on 1 lift" }).className).toMatch(/badge/);
  });
});

describe("17.0 AC7 — the record badge is a brass trophy icon, not an emoji", () => {
  it("draws an SVG trophy inside the labeled badge", async () => {
    const ws = finishedWorkouts(1);
    setup(ws, { records: [makePersonalRecord({ workoutId: ws[0]!.id })] });
    await screen.findByRole("list", { name: "Finished workouts" });

    const badge = screen.getByRole("img", { name: "Records on 1 lift" });
    expect(badge.className).toMatch(/badge/);
    expect(badge.querySelector("svg")).not.toBeNull();
    expect(badge.textContent).not.toMatch(/\u{1F3C6}/u);
  });
});

/** Minor 678: each record names its lift, so a count of lifts can't hold only because every record mints its own. */
const LIFT_A = { exerciseId: "40000000-0000-4000-8000-0000000000a1", sourceExerciseId: "40000000-0000-4000-8000-0000000000a1", exerciseName: "Bench Press" };
const LIFT_B = { exerciseId: "40000000-0000-4000-8000-0000000000a2", sourceExerciseId: "40000000-0000-4000-8000-0000000000a2", exerciseName: "Squat" };

describe("08.0 AC12 — the record badge", () => {
  it("0 → no badge; 1 → 'Records on 1 lift'; 2 → 'Records on 2 lifts' (Spec 07.6)", async () => {
    const ws = finishedWorkouts(4);
    setup(ws, {
      records: [
        makePersonalRecord({ workoutId: ws[1]!.id, ...LIFT_A }),
        makePersonalRecord({ workoutId: ws[2]!.id, ...LIFT_A }),
        makePersonalRecord({ workoutId: ws[2]!.id, recordType: "best_est_1rm", ...LIFT_B }),
        // Minor 678: two records on one lift count once.
        makePersonalRecord({ workoutId: ws[3]!.id, ...LIFT_A }),
        makePersonalRecord({ workoutId: ws[3]!.id, recordType: "best_est_1rm", ...LIFT_A }),
      ],
    });
    await screen.findByRole("list", { name: "Finished workouts" });

    expect(screen.getByRole("img", { name: "Records on 2 lifts" })).toBeInTheDocument();
    expect(screen.getAllByRole("img", { name: "Records on 1 lift" })).toHaveLength(2);
    expect(screen.getAllByRole("img", { name: /^Records on / })).toHaveLength(3);
  });
});

describe("08.0 AC13 — Load more, and the end", () => {
  it("appends the next page with the first page's cursor, then disappears at next: null", async () => {
    const { fake, user } = setup(finishedWorkouts(25));
    await screen.findByRole("list", { name: "Finished workouts" });
    expect(rows()).toHaveLength(20);

    await user.click(screen.getByRole("button", { name: "Load more" }));

    await waitFor(() => expect(rows()).toHaveLength(25));
    expect(historyGets(fake)[1]!.search).toBe("?limit=20&cursor=fake.20");
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("a double tap issues one page-2 request (Review Focus 4)", async () => {
    const { fake, user } = setup(finishedWorkouts(25));
    await screen.findByRole("list", { name: "Finished workouts" });
    await user.dblClick(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(rows()).toHaveLength(25));
    expect(historyGets(fake)).toHaveLength(2);
  });

  it("has no scroll listener or observer (source scan)", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const sources = readdirSync(here).filter((n) => /\.tsx?$/.test(n) && !/\.test\./.test(n));
    expect(sources.length).toBeGreaterThan(0);
    for (const f of sources) {
      expect(readFileSync(join(here, f), "utf8")).not.toMatch(/IntersectionObserver|addEventListener\(\s*["']scroll|onScroll/);
    }
  });
});

describe("08.0 AC14 — empty and loading states", () => {
  it("shows the empty state with a link to Workouts and no Load more", async () => {
    setup([]);
    expect(await screen.findByText("No finished workouts yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to Workouts" })).toHaveAttribute("href", "/app/workouts");
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("shows the history spinner while page 1 is pending", async () => {
    const gate = deferred<void>();
    const fake = createWorkoutFake();
    prepareApp({ auth, fake });
    server.use(
      http.get(`${API_BASE_URL}/v1/workouts`, async () => {
        await gate.promise;
        return HttpResponse.json({ items: [], next: null });
      }),
    );
    renderApp("/app/history");

    expect(await screen.findByText("Loading your history…")).toBeInTheDocument();
    gate.resolve();
    expect(await screen.findByText("No finished workouts yet")).toBeInTheDocument();
  });
});

const LIST = { method: "GET", path: /^\/v1\/workouts$/ };

/** Register the failure before the first request: the screen fetches page 1 on mount. */
function setupFailing(finished: WorkoutDetail[], response: () => Response, times = 1) {
  const fake = createWorkoutFake({ finished });
  fake.failNext(LIST, response, times);
  prepareApp({ auth, fake });
  return { fake, ...renderApp("/app/history") };
}

describe("08.0 AC15 — the first page fails", () => {
  it.each([
    ["a 500", () => problemResponse(500, "internal")],
    ["a network failure", () => HttpResponse.error()],
    ["an unknown 4xx", () => problemResponse(418, "teapot")],
  ])("%s → full notice with Try again; no rows", async (_label, response) => {
    const { user } = setupFailing(finishedWorkouts(1), response);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load your history");
    expect(screen.queryByRole("list", { name: "Finished workouts" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("list", { name: "Finished workouts" })).toBeInTheDocument();
  });

  it("shows the request id and reports only the unknown kind", async () => {
    setupFailing([], () => problemResponse(418, "teapot"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Request ID: /);
    await waitFor(() =>
      expect(observability.reportError).toHaveBeenCalledWith(expect.anything(), { source: "history", op: "load-history" }),
    );
  });

  it("does not report an expected failure (a 500)", async () => {
    setupFailing([], () => problemResponse(500, "internal"));
    await screen.findByRole("alert");
    expect(observability.reportError).not.toHaveBeenCalled();
  });
});

describe("08.0 AC16 — a later page, or a background refresh, fails", () => {
  it("Load more failing keeps the rows; Try again re-requests the same cursor", async () => {
    const { fake, user } = setup(finishedWorkouts(25));
    await screen.findByRole("list", { name: "Finished workouts" });
    fake.failNext(LIST, () => problemResponse(500, "internal"));

    await user.click(screen.getByRole("button", { name: "Load more" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load more");
    expect(rows()).toHaveLength(20);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(rows()).toHaveLength(25));
    expect(historyGets(fake).slice(1).map((r) => r.search)).toEqual([
      "?limit=20&cursor=fake.20",
      "?limit=20&cursor=fake.20",
    ]);
  });

  it("a failed background refresh keeps the cached rows", async () => {
    const { fake, user, queryClient } = setup(finishedWorkouts(2));
    await screen.findByRole("list", { name: "Finished workouts" });
    fake.failNext(LIST, () => problemResponse(500, "internal"));

    await queryClient.invalidateQueries({ queryKey: ["history"] });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't refresh your history");
    expect(rows()).toHaveLength(2);
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(rows()).toHaveLength(2);
  });
});

describe("08.0 AC13/AC16 — Load more never cancels a refresh in flight (final review I1)", () => {
  it("while an invalidation refetch runs, Load more is disabled and the refreshed rows still land", async () => {
    const ws = finishedWorkouts(25);
    const { fake, user, queryClient } = setup(ws);
    await screen.findByRole("list", { name: "Finished workouts" });
    // The newest workout is deleted elsewhere (e.g. from its summary), and History refetches.
    fake.state.finished.delete(ws[24]!.id);
    const gate = deferred<void>();
    server.use(
      // Returning nothing falls through to the fake's handler once the gate opens.
      http.get(`${API_BASE_URL}/v1/workouts`, async () => {
        await gate.promise;
      }, { once: true }),
    );
    void queryClient.invalidateQueries({ queryKey: ["history"] });
    await waitFor(() => expect(queryClient.isFetching({ queryKey: ["history"] })).toBe(1));

    const loadMore = screen.getByRole("button", { name: /Load more|Loading/ });
    expect(loadMore).toBeDisabled();
    await user.click(loadMore);
    gate.resolve();

    expect(rows()[0]).toHaveTextContent(/^Fri, Sep 25/); // still the cached rows until the gate opens
    await waitFor(() => expect(screen.queryByRole("link", { name: /Fri, Sep 25/ })).toBeNull());
    expect(rows()[0]).toHaveTextContent(/^Thu, Sep 24/);
  });
});

describe("08.0 AC17 — a stale cursor resets the list", () => {
  const staleCursor = () =>
    problemResponse(422, "validation-error", { errors: [{ path: "cursor", message: "Invalid cursor" }] });

  it("422 on cursor → page 1 again, no notice, reported once with static tags", async () => {
    const { fake, user } = setup(finishedWorkouts(25));
    await screen.findByRole("list", { name: "Finished workouts" });
    fake.failNext(LIST, staleCursor);

    await user.click(screen.getByRole("button", { name: "Load more" }));

    await waitFor(() => expect(historyGets(fake)).toHaveLength(3));
    expect(historyGets(fake)[2]!.search).toBe("?limit=20");
    expect(await screen.findByRole("list", { name: "Finished workouts" })).toBeInTheDocument();
    await waitFor(() => expect(rows()).toHaveLength(20));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(observability.reportError).toHaveBeenCalledTimes(1);
    expect(observability.reportError).toHaveBeenCalledWith(expect.anything(), { source: "history", op: "stale-cursor" });
  });

  it("a 422 on another field is not a reset", async () => {
    const { fake, user } = setup(finishedWorkouts(25));
    await screen.findByRole("list", { name: "Finished workouts" });
    fake.failNext(LIST, () =>
      problemResponse(422, "validation-error", { errors: [{ path: "limit", message: "Too big" }] }),
    );
    await user.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load more");
    expect(historyGets(fake)).toHaveLength(2);
  });

  it("a second stale cursor in the same mount shows the notice instead of looping", async () => {
    const { fake, user } = setup(finishedWorkouts(25));
    await screen.findByRole("list", { name: "Finished workouts" });
    fake.failNext(LIST, staleCursor);
    await user.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(historyGets(fake)).toHaveLength(3));
    await waitFor(() => expect(rows()).toHaveLength(20));

    fake.failNext(LIST, staleCursor);
    await user.click(screen.getByRole("button", { name: "Load more" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load more");
    expect(historyGets(fake)).toHaveLength(4);
    // Reported every time (§5.4 "always"), and Try again restarts from page 1 instead of resending the dead cursor.
    expect(observability.reportError).toHaveBeenCalledTimes(2);
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(historyGets(fake)).toHaveLength(5));
    expect(historyGets(fake)[4]!.search).toBe("?limit=20");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(rows()).toHaveLength(20);
  });
});

describe("08.0 AC22 — units follow the profile", () => {
  it("volumes render in lb for an lb profile", async () => {
    setup(finishedWorkouts(1), { unitPreference: "lb" });
    await screen.findByRole("list", { name: "Finished workouts" });
    expect(rows()[0]).toHaveTextContent("1 set · 1,102.3 lb");
  });
});

describe("10.1 AC25 — the History row shows the routine name", () => {
  it("appends ' · {routineName}' to the date; unchanged when null; the badge keeps its own box", async () => {
    const [a, b] = finishedWorkouts(2, (i) => ({ routineName: i === 0 ? "Push A — a very long routine name that must not wrap" : null }));
    setup([a!, b!], { records: [makePersonalRecord({ workoutId: a!.id })] });
    await screen.findByRole("list", { name: "Finished workouts" });
    const [newest, older] = rows();
    expect(older).toHaveTextContent(/^Tue, Sep 1 · Push A — a very long routine name that must not wrap/);
    expect(newest!.firstElementChild!.firstElementChild!.textContent).toMatch(/^Wed, Sep 2$/);
    const date = older!.querySelector("span > span")!;
    expect(date.className).toMatch(/date/);
    expect(within(older!).getByRole("img", { name: "Records on 1 lift" }).className).toMatch(/badge/);
  });
});

describe("17.2 AC31 / AC33 — the badge is a trophy with a count, only when the workout holds records", () => {
  it("shows 'PR on N lift(s)' in the row for recordCount above zero, and nothing for zero (Spec 07.6)", async () => {
    const ws = finishedWorkouts(3);
    setup(ws, {
      records: [
        makePersonalRecord({ workoutId: ws[1]!.id, ...LIFT_A }),
        makePersonalRecord({ workoutId: ws[2]!.id, ...LIFT_A }),
        makePersonalRecord({ workoutId: ws[2]!.id, recordType: "best_est_1rm", ...LIFT_B }),
      ],
    });
    await screen.findByRole("list", { name: "Finished workouts" });
    const [newest, middle, oldest] = rows(); // newest first: ws[2] holds beaten records on 2 lifts, ws[1] on 1, ws[0] none
    expect(within(newest!).getByRole("img", { name: "Records on 2 lifts" })).toHaveTextContent("PR on 2 lifts");
    expect(within(middle!).getByRole("img", { name: "Records on 1 lift" })).toHaveTextContent("PR on 1 lift");
    expect(within(oldest!).queryByRole("img")).toBeNull(); // zero records: no badge, the row is unchanged
    expect(oldest).not.toHaveTextContent(/\bPRs?\b/);
  });

  it("the trophy is decorative and the visible count is the badge's own text", async () => {
    const ws = finishedWorkouts(1);
    setup(ws, { records: [makePersonalRecord({ workoutId: ws[0]!.id })] });
    await screen.findByRole("list", { name: "Finished workouts" });
    const badge = screen.getByRole("img", { name: "Records on 1 lift" });
    expect(badge.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(badge.textContent?.trim()).toBe("PR on 1 lift");
  });
});

describe("13.2 AC24 — history marks itself shown", () => {
  it("only once its first page has drawn", async () => {
    const fake = createWorkoutFake({ finished: finishedWorkouts(1) });
    prepareApp({ auth, fake });
    const held = holdGet("/v1/workouts");
    renderApp("/app/history");
    await waitFor(() => expect(held.reached()).toBe(true));
    expect(markedShown("history")).toBe(false);
    held.release();
    expect(await screen.findByRole("list", { name: "Finished workouts" })).toBeInTheDocument();
    expect(markedShown("history")).toBe(true);
  });
});
