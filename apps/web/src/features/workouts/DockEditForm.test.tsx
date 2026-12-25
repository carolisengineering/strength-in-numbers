import type { PlannedSet, WorkoutDetail } from "@sin/core";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The form's own failure line: live, the outbox resolves every write at once, so a throw only reaches the form when the
// write itself throws (the sheet's minor 908 case). A test sets `reject` to have the next update or delete throw it.
// `hold` makes the next update wait on it first, to keep a save in flight.
const fail = vi.hoisted(() => ({ update: null as unknown, remove: null as unknown, hold: null as Promise<void> | null }));
vi.mock("./useWorkoutMutations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./useWorkoutMutations")>();
  const throwing = <T extends { mutateAsync: (...args: never[]) => Promise<unknown> }>(real: T, key: "update" | "remove"): T => ({
    ...real,
    mutateAsync: async (...args: never[]) => {
      if (key === "update" && fail.hold !== null) {
        const hold = fail.hold;
        fail.hold = null;
        await hold;
      }
      const error = fail[key];
      if (error !== null) {
        fail[key] = null;
        throw error;
      }
      return real.mutateAsync(...args);
    },
  });
  return {
    ...actual,
    useUpdateSet: () => throwing(actual.useUpdateSet(), "update"),
    useDeleteSet: () => throwing(actual.useDeleteSet(), "remove"),
  };
});

import { auth } from "../../test/authStub";
import { resetDockForm, setDockForm } from "../../test/desktop";
import { observability } from "../../test/observabilityStub";
import { stubOnline } from "../../test/onlineStub";
import { apiError, problemResponse } from "../../test/problems";
import { quiet } from "../../test/quiet";
import { card, deleteSetIn, loggedRow } from "../../test/sessionHelpers";
import { makeSet, type ExerciseSpec } from "../../test/workoutFixtures";
import { cleanupApp, startLiveSession } from "../../test/workoutHarness";
import { WORKOUT_KEYS } from "./queries";

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  fail.update = null;
  fail.remove = null;
  setDockForm("full");
});
afterEach(() => cleanupApp());

const online = stubOnline();

const planned = (n: number): PlannedSet[] =>
  Array.from({ length: n }, () => ({ setType: "working", repsLow: 8, repsHigh: 8, weight: 47.5, weightUnit: "lb" }));
const logged = (setNumber: number, reps = 8) => makeSet({ setNumber, weight: 47.5, weightUnit: "lb", reps });
const press = (o: Partial<ExerciseSpec> = {}): ExerciseSpec => ({ modality: "weight_reps", name: "Overhead Press", plannedSets: planned(3), sets: [logged(1), logged(2)], ...o });

const slot = (): HTMLElement => document.querySelector<HTMLElement>("[data-dock-slot]")!;
const dockForm = () => within(slot()).getByRole("form");
const barButton = () => slot().querySelector<HTMLElement>("[data-session-bar] > button")!;
const reps = () => within(dockForm()).getByLabelText("Reps") as HTMLInputElement;
const weight = () => within(dockForm()).getByLabelText("Weight") as HTMLInputElement;
const increaseReps = () => within(dockForm()).getByRole("button", { name: /increase reps/ });
const patches = (fake: Awaited<ReturnType<typeof startLiveSession>>["fake"]) => fake.requestsTo("PATCH", /\/sets\//);

async function setup(exercises: ExerciseSpec[] = [press()]) {
  return startLiveSession(auth, { exercises, unitPreference: "lb" });
}

async function editRow(user: Awaited<ReturnType<typeof setup>>["user"], n: number, name = "Overhead Press") {
  await user.click(loggedRow(name, n));
  await within(slot()).findByRole("form", { name: `Edit set ${n} of ${name}` });
}

const offline = () => {
  online.set(false);
  window.dispatchEvent(new Event("offline"));
};
const backOnline = () => {
  online.set(true);
  window.dispatchEvent(new Event("online"));
};

describe("17.9 AC21 — load", () => {
  it("a tapped logged row loads into the dock: its label, its values, the row marked, the bar's Save", async () => {
    const { user } = await setup();
    await editRow(user, 2);
    const form = dockForm();
    expect(form).toHaveTextContent("Editing set 2 · Overhead Press");
    expect(form).toHaveTextContent("Was 47.5 lb × 8");
    expect(weight().value).toBe("47.5");
    expect(reps().value).toBe("8");
    expect(loggedRow("Overhead Press", 2)).toHaveAttribute("aria-pressed", "true");
    expect(loggedRow("Overhead Press", 2)).toHaveTextContent("Editing");
    expect(loggedRow("Overhead Press", 2).className).toMatch(/selected/);
    expect(loggedRow("Overhead Press", 1)).toHaveAttribute("aria-pressed", "false");
    expect(barButton()).toHaveTextContent("Save 47.5 × 8");
    expect(barButton()).toHaveAccessibleName("Save 47.5 × 8, set 2 of Overhead Press");
    const actions = [...form.querySelectorAll("[data-panel-actions] button")].map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(actions).toEqual(["Cancel", "Warm-up for Overhead Press", "More set options for Overhead Press"]);
    expect(screen.getByTestId("session-announcement")).toHaveTextContent("Editing set 2 of Overhead Press");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("compact: the same, without the Was line", async () => {
    setDockForm("compact");
    const { user } = await setup();
    await editRow(user, 2);
    expect(dockForm()).toHaveTextContent("Editing set 2 · Overhead Press");
    expect(dockForm()).not.toHaveTextContent("Was ");
    expect(barButton()).toHaveTextContent("Save 47.5 × 8");
  });

  it("focus stays on the tapped row; Cancel puts it back on the row, Save on the bar's button", async () => {
    const { user } = await setup();
    await editRow(user, 2);
    expect(loggedRow("Overhead Press", 2)).toHaveFocus();
    await user.click(within(dockForm()).getByRole("button", { name: "Cancel" }));
    await within(slot()).findByRole("form", { name: "Log a set of Overhead Press" });
    await waitFor(() => expect(loggedRow("Overhead Press", 2)).toHaveFocus());
    await editRow(user, 2);
    await user.click(increaseReps());
    await user.click(barButton());
    await within(slot()).findByRole("form", { name: "Log a set of Overhead Press" });
    await waitFor(() => expect(barButton()).toHaveFocus());
  });
});

describe("17.9 AC22 — save", () => {
  it("Reps +1 and Save sends one PATCH of just the reps, then the dock shows the new set's panel and the row × 9", async () => {
    const { fake, user } = await setup();
    await editRow(user, 2);
    await user.click(increaseReps());
    expect(barButton()).toHaveTextContent("Save 47.5 × 9");
    await user.click(barButton());
    await within(slot()).findByRole("form", { name: "Log a set of Overhead Press" });
    await waitFor(() => expect(patches(fake)).toHaveLength(1));
    expect(patches(fake)[0]!.body).toEqual({ reps: 9 });
    await waitFor(() => expect(loggedRow("Overhead Press", 2)).toHaveTextContent("47.5 lb × 9"));
    expect(loggedRow("Overhead Press", 2)).toHaveAttribute("aria-pressed", "false");
  });

  it("Save with nothing changed sends nothing and returns", async () => {
    const { fake, user } = await setup();
    await editRow(user, 2);
    await user.click(barButton());
    await within(slot()).findByRole("form", { name: "Log a set of Overhead Press" });
    await quiet();
    expect(patches(fake)).toHaveLength(0);
  });

  it("Enter in Reps saves", async () => {
    const { fake, user } = await setup();
    await editRow(user, 2);
    await user.clear(reps());
    await user.type(reps(), "10{Enter}");
    await within(slot()).findByRole("form", { name: "Log a set of Overhead Press" });
    await waitFor(() => expect(patches(fake)).toHaveLength(1));
    expect(patches(fake)[0]!.body).toEqual({ reps: 10 });
  });

  it("a write that throws a 422 keeps the edit, shows the field's message and keeps Reps at 9", async () => {
    const { user } = await setup();
    await editRow(user, 2);
    await user.click(increaseReps());
    fail.update = apiError(422, "validation-error", { errors: [{ path: "reps", message: "Too many reps" }] });
    await user.click(barButton());
    expect(await within(dockForm()).findByText("Too many reps")).toBeInTheDocument();
    expect(dockForm()).toHaveAccessibleName("Edit set 2 of Overhead Press");
    expect(reps().value).toBe("9");
  });

  it("a write that throws a 503 shows the retry text as an alert, and the edit stays", async () => {
    const { user } = await setup();
    await editRow(user, 2);
    await user.click(increaseReps());
    fail.update = apiError(503, "about:blank");
    await user.click(barButton());
    expect(await within(dockForm()).findByRole("alert")).toHaveTextContent(/try again/i);
    expect(dockForm()).toHaveAccessibleName("Edit set 2 of Overhead Press");
  });

  it("a 422 from the server marks the row Couldn't save, as the sheet's does (06.2 AC14), and the dock goes back", async () => {
    const { fake, user } = await setup();
    await editRow(user, 2);
    await user.click(increaseReps());
    fake.failNext({ method: "PATCH", path: /\/sets\// }, () => problemResponse(422, "validation-error", { errors: [{ path: "reps", message: "Too many reps" }] }));
    await user.click(barButton());
    await within(slot()).findByRole("form", { name: "Log a set of Overhead Press" });
    expect(await within(card("Overhead Press")).findByText("Couldn't save")).toBeInTheDocument();
  });

  it("choosing another exercise ends the edit", async () => {
    const { user } = await setup([press(), { modality: "weight_reps", name: "Row" }]);
    await editRow(user, 2);
    await user.click(within(within(card("Row")).getByRole("heading", { level: 2 })).getByRole("button"));
    await within(slot()).findByRole("form", { name: "Log a set of Row" });
    await user.click(within(within(card("Overhead Press")).getByRole("heading", { level: 2 })).getByRole("button"));
    await within(slot()).findByRole("form", { name: "Log a set of Overhead Press" });
    expect(loggedRow("Overhead Press", 2)).toHaveAttribute("aria-pressed", "false");
  });

  it("the edited set leaving the list (another device) ends the edit", async () => {
    const { user, queryClient } = await setup();
    await editRow(user, 2);
    act(() => {
      queryClient.setQueryData<WorkoutDetail>(WORKOUT_KEYS.active, (w) =>
        w ? { ...w, exercises: w.exercises.map((e) => ({ ...e, sets: e.sets.filter((s) => s.setNumber !== 2) })) } : w,
      );
    });
    await within(slot()).findByRole("form", { name: "Log a set of Overhead Press" });
  });

  it("falling back to inline ends the edit", async () => {
    const { user } = await setup();
    await editRow(user, 2);
    act(() => setDockForm("inline"));
    await waitFor(() => expect(within(card("Overhead Press")).getByRole("form", { name: "Log a set of Overhead Press" })).toBeInTheDocument());
    expect(loggedRow("Overhead Press", 2)).not.toHaveAttribute("aria-pressed");
    act(() => setDockForm("full"));
    await within(slot()).findByRole("form", { name: "Log a set of Overhead Press" });
  });

  it("no Undo shows while editing", async () => {
    const { user } = await setup();
    await user.click(barButton()); // log set 3, which offers Undo
    expect(await within(slot()).findByRole("button", { name: /^Undo/ })).toBeInTheDocument();
    await editRow(user, 2);
    expect(within(slot()).queryByRole("button", { name: /^Undo/ })).toBeNull();
  });
});

describe("17.9 AC23 — the next set's draft comes back", () => {
  it("after Cancel", async () => {
    const { user } = await setup();
    await user.clear(weight());
    await user.type(weight(), "50");
    await editRow(user, 1);
    await user.click(within(dockForm()).getByRole("button", { name: "Cancel" }));
    await within(slot()).findByRole("form", { name: "Log a set of Overhead Press" });
    expect(weight().value).toBe("50");
  });

  it("after Save", async () => {
    const { user } = await setup();
    await user.clear(weight());
    await user.type(weight(), "50");
    await editRow(user, 1);
    await user.click(increaseReps());
    await user.click(barButton());
    await within(slot()).findByRole("form", { name: "Log a set of Overhead Press" });
    expect(weight().value).toBe("50");
  });
});

describe("17.9 AC24 — another row", () => {
  it("with the edit unchanged, another row loads", async () => {
    const { user } = await setup();
    await editRow(user, 2);
    await editRow(user, 1);
  });

  it("after a change, another row keeps the edit", async () => {
    const { user } = await setup();
    await editRow(user, 2);
    await user.click(increaseReps());
    await user.click(loggedRow("Overhead Press", 1));
    await quiet();
    expect(dockForm()).toHaveAccessibleName("Edit set 2 of Overhead Press");
    expect(reps().value).toBe("9");
    expect(screen.getByTestId("session-announcement")).toHaveTextContent("Save or cancel set 2 first");
  });

  it("the same row again, unchanged, closes the edit", async () => {
    const { user } = await setup();
    await editRow(user, 2);
    await user.click(loggedRow("Overhead Press", 2));
    await within(slot()).findByRole("form", { name: "Log a set of Overhead Press" });
  });
});

describe("17.9 AC26 — every row kind loads into the dock", () => {
  it("a flagged Needs data row", async () => {
    const { fake, user } = await setup([press({ plannedSets: [], sets: [logged(1), makeSet({ setNumber: 2, weight: null, weightUnit: null, reps: 8, isComplete: false })] })]);
    await user.click(screen.getByRole("button", { name: "Workout menu" }));
    await user.click(screen.getAllByRole("button", { name: "Finish workout" }).find((button) => !slot().contains(button))!);
    await user.click(within(await screen.findByRole("dialog", { name: "Finish workout?" })).getByRole("button", { name: "Finish" }));
    const flagged = await within(card("Overhead Press")).findByRole("button", { name: /Needs data/ });
    await user.click(flagged);
    await within(slot()).findByRole("form", { name: "Edit set 2 of Overhead Press" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.type(weight(), "40");
    await user.click(barButton());
    await waitFor(() => expect(patches(fake).length).toBeGreaterThanOrEqual(1));
  });

  it("a failed row's Edit button", async () => {
    const { fake, user } = await setup([press({ sets: [logged(1)] })]);
    fake.failNext({ method: "POST", path: /\/sets$/ }, () => problemResponse(422, "validation-error", { errors: [{ path: "weight", message: "Too heavy" }] }));
    await user.click(barButton());
    await within(card("Overhead Press")).findByText("Couldn't save");
    await user.click(within(card("Overhead Press")).getByRole("button", { name: "Edit set 2 of Overhead Press" }));
    await within(slot()).findByRole("form", { name: "Edit set 2 of Overhead Press" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("review minor: Cancel from a failed row's Edit gives focus back to that Edit button", async () => {
    const { fake, user } = await setup([press({ sets: [logged(1)] })]);
    fake.failNext({ method: "POST", path: /\/sets$/ }, () => problemResponse(422, "validation-error", { errors: [{ path: "weight", message: "Too heavy" }] }));
    await user.click(barButton());
    await within(card("Overhead Press")).findByText("Couldn't save");
    await user.click(within(card("Overhead Press")).getByRole("button", { name: "Edit set 2 of Overhead Press" }));
    await user.click(within(await within(slot()).findByRole("form", { name: "Edit set 2 of Overhead Press" })).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(within(card("Overhead Press")).getByRole("button", { name: "Edit set 2 of Overhead Press" })).toHaveFocus());
  });

  it("a Not saved yet row", async () => {
    const { user } = await setup([press({ sets: [logged(1)] })]);
    offline();
    await user.click(barButton());
    await within(card("Overhead Press")).findByText("Not saved yet");
    await editRow(user, 2);
    expect(screen.queryByRole("dialog")).toBeNull();
    backOnline();
    await quiet();
  });
});

describe("17.9 AC27 — an edit's Save starts no rest and logs nothing", () => {
  it("no rest, no set_logged, no POST", async () => {
    const { fake, user } = await setup();
    await editRow(user, 2);
    await user.click(increaseReps());
    await user.click(barButton());
    await within(slot()).findByRole("form", { name: "Log a set of Overhead Press" });
    await quiet();
    expect(slot().querySelector('[data-state="running"], [data-state="ready"]')).toBeNull();
    expect(observability.track).not.toHaveBeenCalledWith("set_logged", expect.anything());
    expect(fake.requestsTo("POST", /\/sets$/)).toHaveLength(0);
  });
});

describe("17.9 AC28 — a double tap on Save", () => {
  it("two taps make one PATCH and no POST", async () => {
    const { fake, user } = await setup();
    await editRow(user, 2);
    await user.click(increaseReps());
    await user.dblClick(barButton());
    await quiet();
    expect(patches(fake)).toHaveLength(1);
    expect(fake.requestsTo("POST", /\/sets$/)).toHaveLength(0);
  });

  // The confirm's buttons sit over the bar's button (DockBar), so a double tap's second tap lands on the bar the first
  // tap brought back. jsdom has no layout, so the second tap is a click on the bar right after (inside the window).
  it("final review: a double tap on the confirm's Delete set makes one DELETE and no POST", async () => {
    const { fake, user } = await setup();
    await editRow(user, 2);
    await user.click(within(dockForm()).getByRole("button", { name: "More set options for Overhead Press" }));
    await user.click(within(dockForm()).getByRole("button", { name: "Delete set" }));
    await within(slot()).findByRole("button", { name: "Keep set" });
    await user.click(within(slot()).getAllByRole("button", { name: "Delete set" }).find((b) => !dockForm().contains(b))!);
    await user.click(barButton());
    await quiet();
    expect(fake.requestsTo("DELETE", /\/sets\//)).toHaveLength(1);
    expect(fake.requestsTo("POST", /\/sets$/)).toHaveLength(0);
  });

  it("final review: a double tap on Keep set saves nothing", async () => {
    const { fake, user } = await setup();
    await editRow(user, 2);
    await user.click(increaseReps());
    await user.click(within(dockForm()).getByRole("button", { name: "More set options for Overhead Press" }));
    await user.click(within(dockForm()).getByRole("button", { name: "Delete set" }));
    await user.click(await within(slot()).findByRole("button", { name: "Keep set" }));
    await user.click(barButton());
    await quiet();
    expect(patches(fake)).toHaveLength(0);
    expect(fake.requestsTo("DELETE", /\/sets\//)).toHaveLength(0);
  });
});

describe("17.9 AC28 — a double tap in Finish mode (review minor)", () => {
  it("a double tap on Save after the last planned set makes one PATCH and doesn't open Finish workout?", async () => {
    const { fake, user } = await setup([press({ sets: [logged(1), logged(2), logged(3)] })]);
    await editRow(user, 2);
    await user.click(increaseReps());
    await user.dblClick(barButton());
    await quiet();
    expect(patches(fake)).toHaveLength(1);
    expect(screen.queryByRole("dialog", { name: "Finish workout?" })).toBeNull();
  });
});

describe("17.9 AC22 — a save in flight (code review)", () => {
  it("a save that lands after its edit closed (the dock fell back mid-save) doesn't pull focus to the bar later", async () => {
    const { user } = await setup();
    await editRow(user, 2);
    await user.click(increaseReps());
    let release!: () => void;
    fail.hold = new Promise<void>((resolve) => (release = resolve));
    await user.click(barButton());
    act(() => setDockForm("inline"));
    const reps = within(card("Overhead Press")).getByLabelText("Reps", { selector: "input" });
    await user.click(reps);
    release();
    await quiet();
    await user.keyboard("1");
    expect(reps).toHaveFocus();
  });
});

describe("17.9 AC29 — the inline fallback is unchanged", () => {
  it("a tapped row opens the sheet, and no row is a toggle", async () => {
    resetDockForm();
    const { user } = await setup();
    expect(loggedRow("Overhead Press", 2)).not.toHaveAttribute("aria-pressed");
    expect(loggedRow("Overhead Press", 2)).not.toHaveAttribute("data-set-row");
    await user.click(loggedRow("Overhead Press", 2));
    expect(await screen.findByRole("dialog", { name: "Set 2 · Overhead Press" })).toBeInTheDocument();
  });
});

describe("17.9 AC21–AC24 — review focus", () => {
  it("the key swap: an unsaved set syncs while it is edited; the edit stays and Save goes to the server id", async () => {
    const { fake, user, queryClient } = await setup([press({ sets: [logged(1)] })]);
    offline();
    await user.click(barButton());
    await within(card("Overhead Press")).findByText("Not saved yet");
    await editRow(user, 2);
    backOnline();
    await waitFor(() => expect(within(card("Overhead Press")).queryByText("Not saved yet")).toBeNull());
    expect(dockForm()).toHaveAccessibleName("Edit set 2 of Overhead Press");
    expect(loggedRow("Overhead Press", 2)).toHaveAttribute("aria-pressed", "true");
    await user.click(increaseReps());
    await user.click(barButton());
    await waitFor(() => expect(patches(fake)).toHaveLength(1));
    const serverId = queryClient.getQueryData<WorkoutDetail>(WORKOUT_KEYS.active)!.exercises[0]!.sets[1]!.id;
    expect(patches(fake)[0]!.path).toBe(`/v1/sets/${serverId}`);
  });

  it("review minor: after the key swap redraws the row, Cancel gives the redrawn row focus", async () => {
    const { user } = await setup([press({ sets: [logged(1)] })]);
    offline();
    await user.click(barButton());
    await within(card("Overhead Press")).findByText("Not saved yet");
    await editRow(user, 2);
    backOnline();
    await waitFor(() => expect(within(card("Overhead Press")).queryByText("Not saved yet")).toBeNull());
    await user.click(within(dockForm()).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(loggedRow("Overhead Press", 2)).toHaveFocus());
  });

  it("Finish mode: the bar reads Save while editing and Finish workout after, one element throughout", async () => {
    const { user } = await setup([press({ sets: [logged(1), logged(2), logged(3)] })]);
    const button = barButton();
    expect(button).toHaveTextContent("Finish workout");
    await editRow(user, 2);
    expect(barButton()).toBe(button);
    expect(button).toHaveTextContent("Save 47.5 × 8");
    await user.click(within(dockForm()).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(button).toHaveTextContent("Finish workout"));
    expect(barButton()).toBe(button);
  });

  it("review minor: Finish mode, left through Save: the same element reads Finish workout again and keeps focus", async () => {
    const { fake, user } = await setup([press({ sets: [logged(1), logged(2), logged(3)] })]);
    const button = barButton();
    await editRow(user, 2);
    await user.click(increaseReps());
    await user.click(button);
    await waitFor(() => expect(patches(fake)).toHaveLength(1));
    await waitFor(() => expect(button).toHaveTextContent("Finish workout"));
    expect(barButton()).toBe(button);
    expect(button).toHaveFocus();
  });

  it("no advance: a saved edit in a superset leaves current where it was, with no rest", async () => {
    const { user } = await setup([
      { modality: "weight_reps", name: "A", supersetGroup: 1, plannedSets: planned(3), sets: [logged(1)] },
      { modality: "weight_reps", name: "B", supersetGroup: 1, plannedSets: planned(3), sets: [logged(1)] },
    ]);
    await within(slot()).findByRole("form", { name: "Log a set of A" });
    await user.click(loggedRow(/^A,/, 1));
    await within(slot()).findByRole("form", { name: "Edit set 1 of A" });
    await user.click(increaseReps());
    await user.click(barButton());
    await within(slot()).findByRole("form", { name: "Log a set of A" });
    await quiet();
    expect(within(slot()).getByRole("form")).toHaveAccessibleName("Log a set of A");
    expect(slot().querySelector('[data-state="running"], [data-state="ready"]')).toBeNull();
  });

  it("offline: Save returns at once, and the row says Not saved yet with its new reps", async () => {
    const { user } = await setup();
    offline();
    await editRow(user, 2);
    await user.click(increaseReps());
    await user.click(barButton());
    await within(slot()).findByRole("form", { name: "Log a set of Overhead Press" });
    await waitFor(() => expect(loggedRow("Overhead Press", 2)).toHaveTextContent("47.5 lb × 9"));
    expect(loggedRow("Overhead Press", 2)).toHaveTextContent("Not saved yet");
    backOnline();
    await quiet();
  });

  it("re-seed: correcting the last set re-seeds an untouched next-set draft from it (17.4 AC7)", async () => {
    const { user } = await setup([press({ plannedSets: [] })]);
    expect(reps().value).toBe("8");
    await editRow(user, 2);
    await user.clear(reps());
    await user.type(reps(), "10");
    await user.click(barButton());
    await within(slot()).findByRole("form", { name: "Log a set of Overhead Press" });
    await waitFor(() => expect(reps().value).toBe("10"));
  });
});

describe("17.9 AC25 — delete", () => {
  const more = () => within(dockForm()).getByRole("button", { name: "More set options for Overhead Press" });

  it("Delete set is the last button in More's block, and not among the panel's actions", async () => {
    const { user } = await setup();
    await editRow(user, 2);
    await user.click(more());
    const block = within(dockForm()).getByRole("button", { name: "Delete set" }).parentElement!;
    expect(block.lastElementChild).toHaveTextContent("Delete set");
    expect(dockForm().querySelector("[data-panel-actions]")).not.toHaveTextContent("Delete set");
  });

  it("tapping it puts the confirm in the bar's place: the question, Keep set first and focused", async () => {
    const { user } = await setup();
    await editRow(user, 2);
    await user.click(more());
    await user.click(within(dockForm()).getByRole("button", { name: "Delete set" }));
    const keep = await within(slot()).findByRole("button", { name: "Keep set" });
    expect(within(slot()).queryByRole("button", { name: /^Save / })).toBeNull();
    expect(slot()).toHaveTextContent("Delete set 2? 47.5 lb × 8 will be removed.");
    await waitFor(() => expect(keep).toHaveFocus());
    const confirmDelete = within(slot()).getAllByRole("button", { name: "Delete set" }).find((b) => !dockForm().contains(b))!;
    expect(keep.compareDocumentPosition(confirmDelete) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(keep).toHaveAccessibleDescription("Delete set 2? 47.5 lb × 8 will be removed.");
  });

  it("Keep set brings the bar back reading Save, with focus on More's Delete set", async () => {
    const { user } = await setup();
    await editRow(user, 2);
    await user.click(more());
    await user.click(within(dockForm()).getByRole("button", { name: "Delete set" }));
    await user.click(await within(slot()).findByRole("button", { name: "Keep set" }));
    await waitFor(() => expect(barButton()).toHaveTextContent("Save 47.5 × 8"));
    await waitFor(() => expect(within(dockForm()).getByRole("button", { name: "Delete set" })).toHaveFocus());
  });

  it("Delete set sends one DELETE, then the dock shows the new set's panel, row 2 is gone, and focus is on the bar", async () => {
    const { fake, user } = await setup();
    await editRow(user, 2);
    await user.click(more());
    await user.click(within(dockForm()).getByRole("button", { name: "Delete set" }));
    await within(slot()).findByRole("button", { name: "Keep set" });
    await user.click(within(slot()).getAllByRole("button", { name: "Delete set" }).find((b) => !dockForm().contains(b))!);
    await within(slot()).findByRole("form", { name: "Log a set of Overhead Press" });
    await waitFor(() => expect(fake.requestsTo("DELETE", /\/sets\//)).toHaveLength(1));
    expect(() => loggedRow("Overhead Press", 2)).toThrow();
    await waitFor(() => expect(barButton()).toHaveFocus());
  });

  it("a delete that throws a 503 closes the confirm and shows the retry text in the form", async () => {
    const { user } = await setup();
    await editRow(user, 2);
    await user.click(more());
    await user.click(within(dockForm()).getByRole("button", { name: "Delete set" }));
    await within(slot()).findByRole("button", { name: "Keep set" });
    fail.remove = apiError(503, "about:blank");
    await user.click(within(slot()).getAllByRole("button", { name: "Delete set" }).find((b) => !dockForm().contains(b))!);
    expect(await within(dockForm()).findByRole("alert")).toHaveTextContent(/try again/i);
    expect(within(slot()).queryByRole("button", { name: "Keep set" })).toBeNull();
  });

  it("inline, the sheet's confirm is unchanged", async () => {
    resetDockForm();
    const { fake, user } = await setup();
    await user.click(loggedRow("Overhead Press", 2));
    const dialog = await screen.findByRole("dialog", { name: "Set 2 · Overhead Press" });
    await deleteSetIn(user, dialog);
    await waitFor(() => expect(fake.requestsTo("DELETE", /\/sets\//)).toHaveLength(1));
  });
});
