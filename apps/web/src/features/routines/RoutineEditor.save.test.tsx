import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HttpResponse } from "msw";
import { exerciseId } from "../../test/catalogFixtures";
import { quiet } from "../../test/quiet";
import { makeRoutine, makeRoutineItem, routineId } from "../../test/workoutFixtures";
import { createWorkoutFake, problemResponse, type WorkoutFake } from "../../test/workoutFake";
import { cleanupApp, prepareApp, renderApp } from "../../test/workoutHarness";
import { addFromPicker } from "../../test/routineHarness";
import { catalog, pushA } from "../../test/routineFixtures";
import { auth } from "../../test/authStub";
import { observability } from "../../test/observabilityStub";

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanupApp();
});

const writes = (fake: WorkoutFake) =>
  fake.requests.filter((r) => (r.method === "POST" || r.method === "PUT") && r.path.startsWith("/v1/routines"));

async function newRoutine(user: ReturnType<typeof renderApp>["user"], name = "Legs") {
  await screen.findByRole("heading", { level: 1, name: "New routine" });
  await user.type(screen.getByLabelText("Name"), name);
  await addFromPicker(user, /Bench Press/);
}

describe("10.0 AC31 — Save gating and messages", () => {
  it("a pristine new routine shows no errors; Save is disabled", async () => {
    prepareApp({ auth, catalog, fake: createWorkoutFake({ catalog }) });
    renderApp("/app/workouts/routines/new");
    expect(await screen.findByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("each reason sits on its element", async () => {
    prepareApp({ auth, catalog, fake: createWorkoutFake({ catalog }) });
    const { user } = renderApp("/app/workouts/routines/new");
    await screen.findByRole("heading", { level: 1, name: "New routine" });
    await user.type(screen.getByLabelText("Name"), "x");
    await user.clear(screen.getByLabelText("Name"));
    expect(screen.getByLabelText("Name")).toHaveAccessibleDescription(/Give the routine a name/);
    expect(screen.getByText("Add at least one exercise")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });
});

describe("10.0 AC8 — duplicate-name warning in the editor", () => {
  it("warns as you type but keeps Save enabled", async () => {
    prepareApp({ auth, catalog, fake: createWorkoutFake({ catalog, routines: [pushA] }) });
    const { user } = renderApp("/app/workouts/routines/new");
    await newRoutine(user, "push a");
    expect(screen.getByText("You already have a routine with this name")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("Review Focus 4 — renaming to a case variant of itself is fine", async () => {
    const fake = createWorkoutFake({ catalog, routines: [pushA] });
    prepareApp({ auth, catalog, fake });
    const { router, user } = renderApp(`/app/workouts/routines/${routineId(1)}/edit`);
    const name = await screen.findByLabelText("Name");
    await user.clear(name);
    await user.type(name, "push a");
    expect(screen.queryByText("You already have a routine with this name")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/app/workouts/routines/${routineId(1)}`));
    expect(fake.state.routines.get(routineId(1))?.name).toBe("push a");
  });
});

describe("10.0 AC32 — save success and navigation", () => {
  it("create: POST body equals the draft's payload; navigates (replace) to the new preview; one request on double tap", async () => {
    const fake = createWorkoutFake({ catalog });
    prepareApp({ auth, catalog, fake });
    const { router, user } = renderApp("/app/workouts/routines/new");
    await newRoutine(user);
    await addFromPicker(user, /Bench Press/); // a repeated exercise
    await addFromPicker(user, /Barbell Row/);
    const list = screen.getByRole("list", { name: "Exercises" });
    await user.click(within(list).getByRole("button", { name: "Superset Bench Press with Barbell Row" }));
    await user.click(within(list).getAllByRole("button", { name: /^Bench Press/ })[0]!);
    await user.type(screen.getByLabelText("Sets"), "3");
    await user.click(screen.getByRole("button", { name: "Done" }));
    await user.dblClick(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/app\/workouts\/routines\/[0-9a-f-]{36}$/));
    expect(router.state.historyAction).toBe("REPLACE");
    expect(writes(fake)).toHaveLength(1);
    expect(writes(fake)[0]!.body).toEqual({
      name: "Legs",
      items: [
        { exerciseId: exerciseId(1), targetRpe: null, restSeconds: null, supersetGroup: null, sets: [{ setType: "working" }, { setType: "working" }, { setType: "working" }] },
        { exerciseId: exerciseId(1), targetRepsLow: null, targetRepsHigh: null, targetRpe: null, restSeconds: null, supersetGroup: 1 },
        { exerciseId: exerciseId(2), targetRepsLow: null, targetRepsHigh: null, targetRpe: null, restSeconds: null, supersetGroup: 1 },
      ],
    });
    expect(await screen.findByRole("heading", { level: 1, name: "Legs" })).toBeInTheDocument();
  });

  it("edit: PUT the whole document and return to the preview", async () => {
    const fake = createWorkoutFake({ catalog, routines: [pushA] });
    prepareApp({ auth, catalog, fake });
    const { router, user } = renderApp(`/app/workouts/routines/${routineId(1)}/edit`);
    await user.type(await screen.findByLabelText("Notes"), "!");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/app/workouts/routines/${routineId(1)}`));
    expect(writes(fake)[0]).toMatchObject({ method: "PUT", path: `/v1/routines/${routineId(1)}` });
    expect((writes(fake)[0]!.body as { items: unknown[] }).items).toHaveLength(3);
  });
});

describe("10.0 AC33 / AC17 — save failures keep the draft", () => {
  async function failing(response: () => Response) {
    const fake = createWorkoutFake({ catalog });
    fake.failNext({ method: "POST", path: /^\/v1\/routines$/ }, response);
    prepareApp({ auth, catalog, fake });
    const app = renderApp("/app/workouts/routines/new");
    await newRoutine(app.user);
    await app.user.click(screen.getByRole("button", { name: "Save" }));
    return { ...app, fake };
  }

  it("name taken → on the name field, focused", async () => {
    await failing(() => problemResponse(409, "routine-name-taken"));
    await waitFor(() => expect(screen.getByLabelText("Name")).toHaveFocus());
    expect(screen.getByLabelText("Name")).toHaveAccessibleDescription(/You already have a routine with this name/);
    expect(screen.getByLabelText("Name")).toHaveValue("Legs");
  });

  it("limit → the limit text", async () => {
    await failing(() => problemResponse(409, "routine-limit"));
    expect(await screen.findByText("You've reached 50 routines — delete one to add another")).toBeInTheDocument();
  });

  it("retired → marks the submitted row and blocks Save", async () => {
    await failing(() => problemResponse(409, "exercise-retired", { errors: [{ path: "items.0.exerciseId", message: "x" }] }));
    expect(await screen.findByText("No longer available — remove or replace")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("422 → mapped onto the field and reported", async () => {
    await failing(() => problemResponse(422, "validation-error", { errors: [{ path: "items.0.restSeconds", message: "x" }, { path: "weird", message: "y" }] }));
    expect(await screen.findByText("Check the rest — up to 15:00")).toBeInTheDocument();
    expect(screen.getByText("Something in this routine can't be saved — check it and try again")).toBeInTheDocument();
    expect(observability.reportError).toHaveBeenCalledWith(expect.anything(), { source: "routines", op: "save-routine" });
  });

  it.each([
    [() => problemResponse(429, "rate-limited"), "Too many changes in a short time — wait a minute and try again"],
    [() => HttpResponse.error(), "You're offline — your changes are still here, try again when connected"],
    [() => problemResponse(500, "internal"), "Couldn't save this routine — try again."],
  ])("other failure → its message, draft intact", async (response, text) => {
    await failing(response);
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("Legs");
  });

  it("404 on edit → gone notice, Save disabled", async () => {
    const fake = createWorkoutFake({ catalog, routines: [pushA] });
    prepareApp({ auth, catalog, fake });
    const { user } = renderApp(`/app/workouts/routines/${routineId(1)}/edit`);
    await user.type(await screen.findByLabelText("Notes"), "!");
    fake.state.routines.clear();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("That routine no longer exists")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Workouts" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });
});

describe("10.0 AC32 — a save in flight", () => {
  it("locks the form, so nothing typed during a slow save can be lost", async () => {
    const fake = createWorkoutFake({ catalog, routines: [pushA] });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fake.failNext({ method: "PUT", path: /^\/v1\/routines\// }, (() => gate.then(() => problemResponse(500, "internal"))) as unknown as () => Response);
    prepareApp({ auth, catalog, fake });
    const { user } = renderApp(`/app/workouts/routines/${routineId(1)}/edit`);
    await user.type(await screen.findByLabelText("Notes"), "!");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByLabelText("Name")).toBeDisabled());
    expect(screen.getByLabelText("Notes")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add exercise" })).toBeDisabled();
    for (const button of within(screen.getByRole("list", { name: "Exercises" })).getAllByRole("button")) expect(button).toBeDisabled();
    release();
    await waitFor(() => expect(screen.getByLabelText("Name")).toBeEnabled());
  });

  it("a save that lands after the lifter discarded and left does not move them", async () => {
    const fake = createWorkoutFake({ catalog });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const created = new Promise<void>((resolve) => {
      fake.failNext({ method: "POST", path: /^\/v1\/routines$/ }, (() =>
        gate.then(() => {
          resolve();
          return HttpResponse.json(makeRoutine({ id: routineId(7), name: "Legs" }), { status: 201 });
        })) as unknown as () => Response);
    });
    prepareApp({ auth, catalog, fake });
    const { router, user } = renderApp("/app/workouts/routines/new");
    await newRoutine(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Discard changes?" })).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/app/workouts"));
    release();
    await created;
    await quiet();
    expect(router.state.location.pathname).toBe("/app/workouts");
  });
});

describe("10.0 AC32 / AC34 — history after leaving the editor", () => {
  async function fromWorkoutsToEditor() {
    const fake = createWorkoutFake({ catalog, routines: [pushA] });
    prepareApp({ auth, catalog, fake });
    const app = renderApp("/app/workouts");
    await app.user.click(await screen.findByRole("link", { name: /Push A/ }));
    await app.user.click(await screen.findByRole("link", { name: "Edit" }));
    await app.user.type(await screen.findByLabelText("Notes"), "!");
    return app;
  }

  it("Save from an edit opened on the preview returns to it; Back then reaches Workouts", async () => {
    const { router, user } = await fromWorkoutsToEditor();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/app/workouts/routines/${routineId(1)}`));
    await act(() => router.navigate(-1));
    await waitFor(() => expect(router.state.location.pathname).toBe("/app/workouts"));
  });

  it("Cancel (discarding) returns to the preview; Back then reaches Workouts, not the editor", async () => {
    const { router, user } = await fromWorkoutsToEditor();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Discard changes?" })).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/app/workouts/routines/${routineId(1)}`));
    await act(() => router.navigate(-1));
    await waitFor(() => expect(router.state.location.pathname).toBe("/app/workouts"));
  });

  it("a Back taken before the editor unmounts is not swallowed by its discarded guard", async () => {
    const { router, user } = await fromWorkoutsToEditor();
    const preview = `/app/workouts/routines/${routineId(1)}`;
    let editorStillMounted: boolean | null = null;
    // Fires synchronously when the router reaches the preview — before React commits the editor's unmount.
    const unsubscribe = router.subscribe((state) => {
      if (editorStillMounted !== null || state.location.pathname !== preview) return;
      editorStillMounted = screen.queryByRole("heading", { level: 1, name: "Edit routine" }) !== null;
      void router.navigate(-1);
    });
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Discard changes?" })).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/app/workouts"));
    unsubscribe();
    expect(editorStillMounted).toBe(true); // the race this test exists for actually happened
  });
});

describe("10.0 AC33 — a 404 on save forgets the routine", () => {
  it("the deleted routine leaves the cached list", async () => {
    const fake = createWorkoutFake({ catalog, routines: [pushA] });
    prepareApp({ auth, catalog, fake });
    const { router, user } = renderApp(`/app/workouts/routines/${routineId(1)}/edit`);
    await user.type(await screen.findByLabelText("Notes"), "!");
    fake.state.routines.clear();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("That routine no longer exists");
    await user.click(screen.getByRole("link", { name: "Back to Workouts" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Discard changes?" })).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/app/workouts"));
    await screen.findByRole("heading", { level: 2, name: "Routines" });
    await waitFor(() => expect(screen.queryByRole("link", { name: /Push A/ })).toBeNull());
  });
});

describe("10.0 AC31 — the empty-list reason is referenced", () => {
  it("Add exercise is described by 'Add at least one exercise'", async () => {
    prepareApp({ auth, catalog, fake: createWorkoutFake({ catalog }) });
    const { user } = renderApp("/app/workouts/routines/new");
    await user.type(await screen.findByLabelText("Name"), "Legs");
    expect(screen.getByRole("button", { name: "Add exercise" })).toHaveAccessibleDescription(/Add at least one exercise/);
  });
});

describe("17.1 AC5 — targetRpe round-trips through the item sheet untouched", () => {
  async function openBenchAndSave(plan: boolean, exercise: RegExp = /^Bench Press/) {
    const fake = createWorkoutFake({ catalog, routines: [pushA] });
    prepareApp({ auth, catalog, fake });
    const { user } = renderApp(`/app/workouts/routines/${routineId(1)}/edit`);
    const list = await screen.findByRole("list", { name: "Exercises" });
    await user.click(within(list).getAllByRole("button", { name: exercise })[0]!);
    expect(screen.queryByLabelText(/RPE/)).toBeNull();
    if (plan) await user.click(screen.getByRole("button", { name: "Plan each set" }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes(fake)).toHaveLength(1));
    return (writes(fake)[0]!.body as { items: Array<Record<string, unknown>> }).items;
  }

  it("quick mode: opening an item with targetRpe 8.5, Done, Save sends targetRpe 8.5", async () => {
    const items = await openBenchAndSave(false);
    expect(items[0]).toMatchObject({ exerciseId: exerciseId(1), targetRpe: 8.5, restSeconds: 120 });
  });

  it("plan mode: the same item entered into plan mode still sends targetRpe 8.5", async () => {
    const items = await openBenchAndSave(true);
    expect(items[0]).toMatchObject({ exerciseId: exerciseId(1), targetRpe: 8.5, restSeconds: 120 });
    expect(items[0]).toHaveProperty("sets");
  });

  it("an item stored without a target, opened and Done, still sends targetRpe null", async () => {
    const items = await openBenchAndSave(false, /^Barbell Row/); // pushA's item 1: no targetRpe
    expect(items[1]).toMatchObject({ exerciseId: exerciseId(2), targetRpe: null });
    expect(items[0]).toMatchObject({ targetRpe: 8.5 }); // the untouched item keeps its stored value
  });
});

describe("minor 1159 — Edit with an exercise that left the catalog", () => {
  const odd = makeRoutine({
    id: routineId(1),
    name: "Odd",
    items: [makeRoutineItem({ position: 0, exerciseId: exerciseId(1) }), makeRoutineItem({ position: 1, exerciseId: exerciseId(99) })],
  });
  const refused = "This exercise can't be used — remove or replace it";

  it("minor 1159: Save is enabled, the PUT's 422 puts the message on that row", async () => {
    const fake = createWorkoutFake({ catalog, routines: [odd] });
    prepareApp({ auth, catalog, fake });
    const { user } = renderApp(`/app/workouts/routines/${routineId(1)}/edit`);
    await user.type(await screen.findByLabelText("Notes"), "!");
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).not.toBeDisabled();
    await user.click(save);
    const rows = within(screen.getByRole("list", { name: "Exercises" })).getAllByRole("listitem");
    expect(await within(rows[1]!).findByText(refused)).toBeInTheDocument();
    expect(within(rows[0]!).queryByText(refused)).toBeNull();
    expect(writes(fake)).toHaveLength(1);
  });

  it("Review Focus 2: removing the refused row and saving again returns to the preview", async () => {
    const fake = createWorkoutFake({ catalog, routines: [odd] });
    prepareApp({ auth, catalog, fake });
    const { router, user } = renderApp(`/app/workouts/routines/${routineId(1)}/edit`);
    await user.type(await screen.findByLabelText("Notes"), "!");
    await user.click(screen.getByRole("button", { name: "Save" }));
    const list = screen.getByRole("list", { name: "Exercises" });
    const row = within(list).getAllByRole("listitem")[1]!;
    await within(row).findByText(refused);
    await user.click(within(row).getByRole("button", { name: "Options" }));
    await user.click(within(row).getByRole("button", { name: "Remove" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/app/workouts/routines/${routineId(1)}`));
    expect(writes(fake)).toHaveLength(2);
    expect((writes(fake).at(-1)!.body as { items: unknown[] }).items).toHaveLength(1);
  });
});
