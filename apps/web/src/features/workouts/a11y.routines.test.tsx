// Workouts accessibility, the routine screens and one-off controls (refactor 2 PR 8a: split from a11y.test.tsx by area).
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { exerciseId, makeExercise } from "../../test/catalogFixtures";
import { makeRoutine, makeRoutineItem, makeSet, makeWorkoutDetail, routineId } from "../../test/workoutFixtures";
import { createWorkoutFake } from "../../test/workoutFake";
import { catalog, pushSectioned } from "../../test/routineFixtures";
import { prepareApp, renderApp } from "../../test/workoutHarness";
import { finishButton } from "../../test/sessionHelpers";
import { auth } from "../../test/authStub";
import { registerA11ySetup } from "./a11y.shared";

registerA11ySetup();

describe("10.0 AC36 — routine screens, accessibly", () => {
  const catalog = [makeExercise({ id: exerciseId(1), name: "Bench Press" }), makeExercise({ id: exerciseId(2), name: "Barbell Row" })];
  const routine = makeRoutine({
    id: routineId(1),
    name: "Push A",
    items: [
      makeRoutineItem({ position: 0, exerciseId: exerciseId(1), supersetGroup: 1 }),
      makeRoutineItem({ position: 1, exerciseId: exerciseId(2), supersetGroup: 1 }),
    ],
  });

  it("Start screen: one h1 (Start a workout), a named list of links", async () => {
    prepareApp({ auth, catalog, fake: createWorkoutFake({ catalog, routines: [routine] }) });
    renderApp("/app/workouts");
    const list = await screen.findByRole("list", { name: "Routines" });
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual(["Start a workout"]);
    for (const link of within(list).getAllByRole("link")) expect(link).toHaveAccessibleName();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("preview: one h1, a list whose rows name their group", async () => {
    prepareApp({ auth, catalog, fake: createWorkoutFake({ catalog, routines: [routine] }) });
    renderApp(`/app/workouts/routines/${routineId(1)}`);
    const list = await screen.findByRole("list", { name: "Exercises" });
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    for (const row of within(list).getAllByRole("listitem")) expect(row.getAttribute("aria-label")).toMatch(/superset 1/);
  });

  it("editor: one h1, pressed toggles naming both exercises, edge moves disabled not hidden", async () => {
    prepareApp({ auth, catalog, fake: createWorkoutFake({ catalog, routines: [routine] }) });
    const { user } = renderApp(`/app/workouts/routines/${routineId(1)}/edit`);
    const list = await screen.findByRole("list", { name: "Exercises" });
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    const toggle = within(list).getByRole("button", { name: "Superset Bench Press with Barbell Row" });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    const first = within(list).getAllByRole("listitem")[0]!;
    await user.click(within(first).getByRole("button", { name: "Options" }));
    expect(within(first).getByRole("button", { name: "Move up" })).toBeDisabled();
    expect(within(list).getByRole("button", { name: "Bench Press, superset 1" })).toBeInTheDocument();
  });
});

describe("10.3 AC37 — accessibility (component level): editor", () => {
  it("regions, starters as a labeled group, targeted control names, disabled reasons in text", async () => {
    prepareApp({ auth, catalog, fake: createWorkoutFake({ catalog, routines: [pushSectioned] }) });
    const { user } = renderApp(`/app/workouts/routines/${routineId(2)}/edit`);
    await screen.findByLabelText("Name");
    expect(screen.getByRole("region", { name: "Warm-up" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Main" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Options for section Warm-up" }));
    const up = screen.getByRole("button", { name: "Move Warm-up up" });
    expect(up).toBeDisabled();
    expect(up).toHaveAccessibleDescription("This is the first section");
    expect(up).not.toHaveAttribute("title");
    expect(screen.getByRole("button", { name: "Delete section Warm-up" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add section" }));
    const dialog = await screen.findByRole("dialog", { name: "Add section" });
    expect(within(dialog).getByRole("group", { name: "Section names" })).toBeInTheDocument();
    for (const control of dialog.querySelectorAll("input, select, textarea")) expect(control).toHaveAccessibleName();
  });
});

describe("10.5 AC24 — one-off controls, accessibly", () => {
  const oneOff = makeRoutine({
    id: routineId(50),
    name: "Class Fri 16 Oct",
    oneOffUntil: "2099-10-30T12:00:00.000Z",
    items: [makeRoutineItem({ exerciseId: catalog[0]!.id })],
  });

  it("the tag is text inside the row link and inside the preview's region", async () => {
    prepareApp({ auth, catalog, fake: createWorkoutFake({ catalog, routines: [oneOff] }) });
    const { user } = renderApp("/app/workouts");
    const link = await screen.findByRole("link", { name: /One-off/ });
    expect(within(link).getByText("One-off")).toBeInTheDocument();
    await user.click(link);
    const region = await screen.findByRole("region", { name: "Class Fri 16 Oct" });
    expect(within(region).getByText("One-off")).toBeInTheDocument();
  });

  it("the checkbox is native, labeled and keyboard-togglable; Cancel still takes focus first", async () => {
    const active = makeWorkoutDetail({ routineName: oneOff.name, routineIsOneOff: true, exercises: [{ modality: "weight_reps", name: "Bench Press", sets: [makeSet()] }] });
    prepareApp({ auth, catalog, fake: createWorkoutFake({ catalog, routines: [oneOff], active, activeRoutineId: oneOff.id }) });
    const { user } = renderApp("/app/workouts");
    await screen.findByRole("heading", { name: "Workout" });
    await user.click(finishButton());
    const dialog = screen.getByRole("dialog", { name: "Finish workout?" });
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Keep logging" }));
    const box = within(dialog).getByRole("checkbox", { name: "Keep it in my routines" });
    expect(box.tagName).toBe("INPUT");
    expect(box.closest("label")).not.toBeNull();
    for (let i = 0; i < 10 && document.activeElement !== box; i += 1) await user.tab({ shift: true });
    expect(box).toHaveFocus();
    await user.keyboard(" ");
    expect(box).toBeChecked();
  });

  it("Keep's busy, disabled and status states are exposed", async () => {
    const fake = createWorkoutFake({ catalog, routines: [oneOff] });
    prepareApp({ auth, catalog, fake });
    const { user } = renderApp(`/app/workouts/routines/${oneOff.id}`);
    const keep = await screen.findByRole("button", { name: "Keep as a routine" });
    let release!: () => void;
    fake.failNext({ method: "POST", path: /\/keep$/ }, () =>
      new Promise<Response>((resolve) => {
        release = () => resolve(new Response(null, { status: 204 }));
      }) as unknown as Response,
    );
    await user.click(keep);
    expect(keep).toHaveAttribute("aria-busy", "true");
    expect(keep).toBeDisabled();
    release();
    // Amended by deferred minor 47: announced through a polite live region present from first paint, not a status role.
    await waitFor(() => expect(document.querySelector('[aria-live="polite"]')).toHaveTextContent("Kept in your routines."));
  });
});
