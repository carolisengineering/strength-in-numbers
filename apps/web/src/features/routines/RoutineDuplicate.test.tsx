import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Routine } from "@sin/core";

import { exerciseId } from "../../test/catalogFixtures";
import { resetDesktop, setDesktop } from "../../test/desktop";
import { catalog } from "../../test/routineFixtures";
import { createWorkoutFake, problemResponse } from "../../test/workoutFake";
import { makeRoutine, makeRoutineItem, makeRoutineSection, routineId, sectionId } from "../../test/workoutFixtures";
import { cleanupApp, prepareApp, renderApp } from "../../test/workoutHarness";
import { ONE_OFF_TAG } from "./messages";
import { routineDuplicatePath, routinePath, WORKOUTS_PATH } from "./paths";
import { auth } from "../../test/authStub";

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  cleanupApp();
});

/** Two sections (one timed), a superset, planned rows, a quick line, rest, RPE and notes everywhere. */
const full = makeRoutine({
  id: routineId(1),
  name: "Push A",
  notes: "Heavy day",
  sections: [
    makeRoutineSection({ id: sectionId(1), position: 0, name: "Main", notes: "Go heavy" }),
    makeRoutineSection({ id: sectionId(2), position: 1, name: "Finisher", notes: null, timer: { format: "amrap", capSeconds: 600 } }),
  ],
  items: [
    makeRoutineItem({ position: 0, exerciseId: exerciseId(3), targetSets: 3, targetRepsLow: 8, targetRepsHigh: 10, notes: "Strict" }),
    makeRoutineItem({
      position: 1,
      exerciseId: exerciseId(1),
      sectionId: sectionId(1),
      supersetGroup: 1,
      targetRpe: 8,
      restSeconds: 90,
      sets: [
        { setType: "warmup", repsLow: 10, repsHigh: 10, weight: 40, weightUnit: "kg" },
        { setType: "working", repsLow: 5, repsHigh: 5, weight: 80, weightUnit: "kg" },
      ],
    }),
    makeRoutineItem({ position: 2, exerciseId: exerciseId(2), sectionId: sectionId(1), supersetGroup: 1, notes: "Pause at top" }),
    makeRoutineItem({ position: 3, exerciseId: exerciseId(3), sectionId: sectionId(2), targetSets: 1 }),
  ],
});

const working = (repsLow: number, repsHigh: number) => ({ setType: "working", repsLow, repsHigh });
/** `full` as the server must receive it, written out by hand: never derived through the draft code it checks. */
const FULL_COPY_BODY = {
  name: "Push A (copy)",
  notes: "Heavy day",
  sections: [
    { key: "s1", name: "Main", notes: "Go heavy" },
    { key: "s2", name: "Finisher", timer: { format: "amrap", capSeconds: 600 } },
  ],
  items: [
    { exerciseId: exerciseId(3), targetRpe: null, restSeconds: null, supersetGroup: null, notes: "Strict", sets: [working(8, 10), working(8, 10), working(8, 10)] },
    {
      exerciseId: exerciseId(1),
      targetRpe: 8,
      restSeconds: 90,
      supersetGroup: 1,
      sectionKey: "s1",
      sets: [
        { setType: "warmup", repsLow: 10, repsHigh: 10, weight: 40, weightUnit: "kg" },
        { setType: "working", repsLow: 5, repsHigh: 5, weight: 80, weightUnit: "kg" },
      ],
    },
    { exerciseId: exerciseId(2), targetRpe: null, restSeconds: null, supersetGroup: 1, notes: "Pause at top", sectionKey: "s1", targetRepsLow: null, targetRepsHigh: null },
    { exerciseId: exerciseId(3), targetRpe: null, restSeconds: null, supersetGroup: null, sectionKey: "s2", sets: [{ setType: "working" }] },
  ],
};

function start(routines: Routine[] = [full]) {
  const fake = createWorkoutFake({ finished: [], active: null, catalog: [...catalog], routines });
  prepareApp({ auth, fake, catalog: [...catalog] });
  const writes = () => fake.requests.filter((r) => r.method !== "GET");
  return { fake, writes };
}

const editor = () => screen.findByLabelText("Name");
const nameField = () => screen.getByLabelText("Name") as HTMLInputElement;
const rowNames = () => [...document.querySelectorAll<HTMLElement>("li[data-name]")].map((li) => li.dataset.name);
const duplicateLink = () => screen.findByRole("link", { name: "Duplicate" });
const created = (fake: ReturnType<typeof start>["fake"], original: Routine) => [...fake.state.routines.values()].filter((r) => r.id !== original.id);

/** From the original's page, the way a lifter gets there. */
async function duplicateFromPreview(original: Routine = full) {
  const app = renderApp(routinePath(original.id));
  await app.user.click(await duplicateLink());
  await editor();
  return app;
}

describe("10.10 AC1 — Duplicate on the routine's page opens the editor pre-filled, with nothing sent", () => {
  it("shows Duplicate right after Edit", async () => {
    start();
    renderApp(routinePath(full.id));
    const duplicate = await duplicateLink();
    const edit = screen.getByRole("link", { name: "Edit" });
    expect(edit.nextElementSibling).toBe(duplicate);
    expect(duplicate).toHaveAttribute("href", routineDuplicatePath(full.id));
  });

  it("opens a new routine named after the original, and sends no write", async () => {
    const { writes } = start();
    const { router } = await duplicateFromPreview();
    expect(router.state.location.pathname).toBe(routineDuplicatePath(full.id));
    expect(screen.getByRole("heading", { level: 1, name: "New routine" })).toBeInTheDocument();
    expect(nameField()).toHaveValue("Push A (copy)");
    expect(writes()).toEqual([]);
  });
});

describe("10.10 AC1 — a single column at desktop widths (D7, 17.12 AC25)", () => {
  afterEach(() => resetDesktop());

  it("draws no panes beside the copy's editor", async () => {
    setDesktop(true);
    start();
    renderApp(routineDuplicatePath(full.id));
    await editor();
    expect(document.querySelector("[data-pane]")).toBeNull();
  });
});

describe("10.10 AC2, minor 847 — everything carries over", () => {
  it("shows the sections, exercises and notes, and Save sends the original's own body but for the name", async () => {
    const { fake, writes } = start();
    const { user, router } = await duplicateFromPreview();
    expect(rowNames()).toEqual(["Overhead Press", "Bench Press", "Barbell Row", "Overhead Press"]);
    expect(screen.getByLabelText("Notes")).toHaveValue("Heavy day");
    const main = screen.getByRole("region", { name: "Main" });
    expect(within(main).getByText("Go heavy")).toBeInTheDocument();
    expect(within(main).getAllByRole("listitem").map((li) => li.dataset.name)).toEqual(["Bench Press", "Barbell Row"]);
    expect(screen.getByRole("region", { name: "Finisher" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(created(fake, full)).toHaveLength(1));
    await waitFor(() => expect(router.state.location.pathname).toBe(routinePath(created(fake, full)[0]!.id)));
    expect(writes()[0]!.body).toEqual(FULL_COPY_BODY);
  });

  it("minor 847: a routine whose exercise left the catalog duplicates, and the row reads Removed exercise", async () => {
    const odd = makeRoutine({ id: routineId(4), name: "Odd", items: [makeRoutineItem({ position: 0, exerciseId: exerciseId(99) })] });
    start([odd]);
    renderApp(routineDuplicatePath(odd.id));
    await editor();
    expect(nameField()).toHaveValue("Odd (copy)");
    await waitFor(() => expect(rowNames()).toEqual(["Removed exercise"]));
    expect(screen.getByRole("button", { name: "Removed exercise, no longer available" })).toBeInTheDocument();
  });

  it("minor 1159: Save is enabled, the server refuses the removed exercise, and the row says so", async () => {
    const odd = makeRoutine({ id: routineId(4), name: "Odd", items: [makeRoutineItem({ position: 0, exerciseId: exerciseId(99) })] });
    const { fake } = start([odd]);
    const { user } = renderApp(routineDuplicatePath(odd.id));
    await editor();
    await waitFor(() => expect(rowNames()).toEqual(["Removed exercise"]));
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).not.toBeDisabled();
    await user.click(save);
    expect(await screen.findByText("This exercise can't be used — remove or replace it")).toBeInTheDocument();
    expect(created(fake, odd)).toEqual([]);
  });
});

describe("10.10 AC3, minor 848 — a copy opened while the routines list fails", () => {
  it("minor 848: opens as (copy), and Save's 409 marks the name", async () => {
    const taken = makeRoutine({ ...full, id: routineId(2), name: "Push A (copy)" });
    const { fake, writes } = start([full, taken]);
    fake.failNext({ method: "GET", path: /^\/v1\/routines$/ }, () => problemResponse(500, "internal"), 20);
    const { user } = renderApp(routineDuplicatePath(full.id));
    await editor();
    expect(nameField()).toHaveValue("Push A (copy)");
    expect(screen.queryByText("You already have a routine with this name")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(nameField()).toHaveFocus());
    expect(nameField()).toHaveAccessibleDescription(/You already have a routine with this name/);
    expect(writes().map((r) => `${r.method} ${r.path}`)).toEqual(["POST /v1/routines"]);
    expect(fake.state.routines.size).toBe(2);
  });
});

describe("10.10 AC3 — a second duplicate takes the next free name", () => {
  it('opens as "(copy 2)" when "(copy)" exists, and saves without a conflict', async () => {
    const earlier = makeRoutine({ id: routineId(2), name: "Push A (copy)" });
    const { fake, writes } = start([full, earlier]);
    const { user, router } = await duplicateFromPreview();
    expect(nameField()).toHaveValue("Push A (copy 2)");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(router.state.location.pathname).not.toBe(routineDuplicatePath(full.id)));
    expect(writes().map((r) => `${r.method} ${r.path}`)).toEqual(["POST /v1/routines"]);
    expect([...fake.state.routines.values()].map((r) => r.name)).toContain("Push A (copy 2)");
  });

  it("duplicating a copy opens as the next free (copy N) (#450)", async () => {
    const copy = makeRoutine({ ...full, id: routineId(2), name: "Push A (copy)" });
    start([full, copy]);
    await duplicateFromPreview(copy);
    expect(nameField()).toHaveValue("Push A (copy 2)");
  });
});

describe("10.10 AC4 — Save creates one routine and leaves the original unchanged", () => {
  it("sends one POST without oneOff, lands on the new routine's page, and the original is as it was", async () => {
    const { fake, writes } = start();
    const before = structuredClone(fake.state.routines.get(full.id));
    const { user, router, queryClient } = await duplicateFromPreview();
    const cachedBefore = structuredClone((queryClient.getQueryData(["routines", "list"]) as Routine[] | undefined)?.find((r) => r.id === full.id));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(created(fake, full)).toHaveLength(1));
    const copy = created(fake, full)[0]!;
    await waitFor(() => expect(router.state.location.pathname).toBe(routinePath(copy.id)));
    expect(await screen.findByRole("heading", { level: 1, name: "Push A (copy)" })).toBeInTheDocument();
    expect(writes().map((r) => `${r.method} ${r.path}`)).toEqual(["POST /v1/routines"]);
    expect((writes()[0]!.body as Record<string, unknown>).oneOff).toBeUndefined();
    expect(fake.state.routines.get(full.id)).toEqual(before);
    expect(cachedBefore).toBeDefined();
    const cachedAfter = (queryClient.getQueryData(["routines", "list"]) as Routine[]).find((r) => r.id === full.id);
    expect(cachedAfter).toEqual(cachedBefore);
  });

  it("a 409 exercise-retired on Save marks the row, as for any new routine", async () => {
    const { fake } = start();
    fake.failNext({ method: "POST", path: /^\/v1\/routines$/ }, () =>
      problemResponse(409, "exercise-retired", { errors: [{ path: "items.0.exerciseId", message: "x" }] }),
    );
    const { user } = await duplicateFromPreview();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("No longer available — remove or replace")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(created(fake, full)).toEqual([]);
  });
});

describe("10.10 AC5 — the copy is unsaved until Save", () => {
  it("leaving asks first", async () => {
    start();
    const { user, router } = await duplicateFromPreview();
    await user.click(screen.getByRole("link", { name: "History" }));
    const dialog = await screen.findByRole("dialog", { name: "Discard changes?" });
    expect(router.state.location.pathname).toBe(routineDuplicatePath(full.id));
    await user.click(within(dialog).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/app/history"));
  });

  it("Cancel asks, then goes Back to the original's page", async () => {
    const { writes } = start();
    const { user, router } = await duplicateFromPreview();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Discard changes?" })).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(routinePath(full.id)));
    expect(router.state.historyAction).toBe("POP");
    expect(writes()).toEqual([]);
  });

  it("Cancel from a link opened directly goes to Workouts (plan departure 2)", async () => {
    start();
    const { user, router } = renderApp(routineDuplicatePath(full.id));
    await editor();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Discard changes?" })).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(WORKOUTS_PATH));
  });

  it("a reload builds the same copy, and does not count toward (copy N)", async () => {
    start();
    renderApp(routineDuplicatePath(full.id));
    await editor();
    const first = { name: nameField().value, rows: rowNames() };
    cleanup();
    renderApp(routineDuplicatePath(full.id));
    await editor();
    expect({ name: nameField().value, rows: rowNames() }).toEqual(first);
    expect(first.name).toBe("Push A (copy)");
  });

  it("the copy stays, with its edits, when the original is deleted elsewhere", async () => {
    const { fake } = start();
    const { user, queryClient } = await duplicateFromPreview();
    await user.clear(nameField());
    await user.type(nameField(), "Push A light");
    fake.state.routines.delete(full.id);
    await queryClient.refetchQueries({ queryKey: ["routines", "list"] });
    await waitFor(() => expect(fake.requests.some((r) => r.method === "GET" && r.path === `/v1/routines/${full.id}`)).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText("That routine no longer exists")).toBeNull();
    expect(nameField()).toHaveValue("Push A light");
  });

  it("a routine that no longer exists shows the editor route's gone screen", async () => {
    start([]);
    renderApp(routineDuplicatePath(full.id));
    expect(await screen.findByText("That routine no longer exists")).toBeInTheDocument();
    expect(screen.queryByLabelText("Name")).toBeNull();
  });
});

describe("10.10 AC6 — a one-off's copy is a normal routine", () => {
  it("Duplicate shows on a one-off, and its copy is saved without oneOff and shows no one-off tag", async () => {
    const oneOff = makeRoutine({ ...full, id: routineId(3), name: "Friday", oneOffUntil: "2099-01-01T00:00:00.000Z" });
    const { fake, writes } = start([oneOff]);
    const { user, router } = await duplicateFromPreview(oneOff);
    expect(nameField()).toHaveValue("Friday (copy)");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(created(fake, oneOff)).toHaveLength(1));
    const copy = created(fake, oneOff)[0]!;
    await waitFor(() => expect(router.state.location.pathname).toBe(routinePath(copy.id)));
    await screen.findByRole("heading", { level: 1, name: "Friday (copy)" });
    expect((writes()[0]!.body as Record<string, unknown>).oneOff).toBeUndefined();
    expect(copy.oneOffUntil).toBeNull();
    expect(screen.queryByText(ONE_OFF_TAG)).toBeNull();
  });
});
