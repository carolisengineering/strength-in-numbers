import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { HEVY_TEMPLATES_URL, heldCalls, templatesHandler } from "../../../test/hevyHarness";
import { cleanupSendScreen, setupSendScreen, WORKOUT_ID } from "../../../test/hevySendHarness";
import { EXERCISE_A, EXERCISE_B, sendFixture } from "../../../test/hevySendFakes";
import { http, HttpResponse } from "msw";
import { server } from "../../../test/msw/server";
import { findSheetError, sheetBody, sheetRow } from "../../../test/sheetHelpers";
import { hevyFailureSentence } from "./messages";
import { renderApp } from "../../../test/workoutHarness";
import { auth } from "../../../test/authStub";
import { observability } from "../../../test/observabilityStub";
import { ApiError } from "../../../api";
import { HevyError } from "../client/hevyErrors";
import { HEVY_KEYS } from "../keys";
import searchStyles from "../../../ui/SearchInput.module.css";

afterEach(() => {
  cleanup();
  cleanupSendScreen();
});

const NOT_SURE = "Not sure whether Hevy created it. Check Hevy before creating it again.";
const ALREADY = "Hevy already has an exercise with this title. Pick it instead.";

const TEMPLATES = [
  { id: "T-ROW2", title: "Bent Over Row (Barbell)", type: "weight_reps", is_custom: false },
  { id: "T-PLANK", title: "Plank", type: "duration", is_custom: false },
  { id: "T-BURPEE", title: "Burpee", type: "reps_only", is_custom: false },
];

/** Bench is paired; Row (weight_reps) is not — or, with `calories`, Echo Bike (Calories) is not. */
function setup(opts: { calories?: boolean; unpaired?: boolean; holdTemplate?: Promise<void> | (() => Promise<void>) } = {}) {
  const base = sendFixture();
  const detail = opts.calories
    ? { ...base.detail, exercises: [base.detail.exercises[0]!, { ...base.detail.exercises[1]!, exerciseNameSnapshot: "Echo Bike", modalitySnapshot: "calories" as const, sets: [] }] }
    : base.detail;
  const pairs = opts.unpaired ? [] : base.mapping.pairs.filter((p) => p.exerciseId === EXERCISE_A);
  const s = setupSendScreen(auth, { detail, mapping: { pairs, sectionRules: [] }, holdTemplate: opts.holdTemplate });
  server.use(templatesHandler(TEMPLATES));
  return s;
}

async function openSheet() {
  const view = renderApp(`/app/history/${WORKOUT_ID}`);
  await view.user.click(await screen.findByRole("button", { name: "Send to Hevy" }));
  const sheet = await screen.findByRole("dialog", { name: "Match exercises for Hevy" });
  return { ...view, sheet };
}

describe("20.2 AC13 — the sheet", () => {
  it("opens with its heading focused and one card per unmapped exercise; Continue waits for every choice", async () => {
    setup();
    const { sheet } = await openSheet();
    await waitFor(() => expect(document.activeElement).toBe(within(sheet).getByRole("heading", { name: "Match exercises for Hevy" })));
    const card = within(sheet).getByRole("group", { name: "Row" });
    expect(within(card).getByText("Weight × reps · used in this workout")).toBeInTheDocument();
    expect(within(sheet).queryByRole("group", { name: "Bench Press" })).toBeNull();
    expect(within(sheet).getByRole("button", { name: "Continue" })).toBeDisabled();
  });

  it("Pick lists only the acceptable Hevy exercises, searchable; Continue saves one PATCH and the send goes on", async () => {
    const s = setup();
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Row" });
    await user.click(within(card).getByRole("button", { name: "Pick a Hevy exercise" }));
    expect(await within(card).findByRole("button", { name: "Bent Over Row (Barbell) · Weight & reps" })).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: /^Plank/ })).toBeNull();
    await user.type(within(card).getByRole("searchbox", { name: "Search Hevy exercises" }), "zzz");
    expect(within(card).queryByRole("button", { name: /^Bent Over Row/ })).toBeNull();
    await user.clear(within(card).getByRole("searchbox", { name: "Search Hevy exercises" }));
    await user.click(within(card).getByRole("button", { name: "Bent Over Row (Barbell) · Weight & reps" }));
    await user.click(within(sheet).getByRole("button", { name: "Continue" }));
    expect(await within(await screen.findByRole("region", { name: "Hevy" })).findByText(/^Sent to Hevy · /)).toBeInTheDocument();
    expect(s.patches).toEqual([
      { upsert: [{ hevyTemplateId: "T-ROW2", hevyTitle: "Bent Over Row (Barbell)", hevyType: "weight_reps", role: "exercise", exerciseId: EXERCISE_B, measureRule: null, exportAs: true }] },
    ]);
    expect(s.hevy.writes()).toHaveLength(1);
  });

  it("Leave out only saves nothing; the send runs without it and says so", async () => {
    const s = setup();
    const { sheet, user } = await openSheet();
    await user.click(within(within(sheet).getByRole("group", { name: "Row" })).getByRole("button", { name: "Leave out of this workout" }));
    await user.click(within(sheet).getByRole("button", { name: "Continue" }));
    const region = await screen.findByRole("region", { name: "Hevy" });
    expect(await within(region).findByText("Row was left out.")).toBeInTheDocument();
    expect(s.patches).toEqual([]);
    expect((s.hevy.writes()[0]!.body as { workout: { exercises: unknown[] } }).workout.exercises).toHaveLength(1);
  });

  it("a PATCH that fails shows the mapping sentence in the sheet and sends nothing", async () => {
    const s = setup();
    s.failPatch(429);
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Row" });
    await user.click(within(card).getByRole("button", { name: "Pick a Hevy exercise" }));
    await user.click(await within(card).findByRole("button", { name: "Bent Over Row (Barbell) · Weight & reps" }));
    await user.click(within(sheet).getByRole("button", { name: "Continue" }));
    expect(await findSheetError()).toHaveTextContent(/\S/);
    expect(s.link.log.filter((r) => r.method === "POST")).toEqual([]);
    expect(s.hevy.writes()).toEqual([]);
  });

  it("code review 6: the exercises left out stay out for Check Hevy (no second trip to the sheet)", async () => {
    const s = setup();
    s.hevy.fail("create", "network");
    const { sheet, user } = await openSheet();
    await user.click(within(within(sheet).getByRole("group", { name: "Row" })).getByRole("button", { name: "Leave out of this workout" }));
    await user.click(within(sheet).getByRole("button", { name: "Continue" }));
    const region = await screen.findByRole("region", { name: "Hevy" });
    await user.click(await within(region).findByRole("button", { name: "Check Hevy" }));
    expect(await within(await screen.findByRole("region", { name: "Hevy" })).findByText("Not in Hevy yet.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Match exercises for Hevy" })).toBeNull();
  });

  it("code review 8: every exercise left out can't continue", async () => {
    const base = sendFixture();
    setupSendScreen(auth, { detail: base.detail, mapping: { pairs: [], sectionRules: [] } });
    server.use(templatesHandler(TEMPLATES));
    const { sheet, user } = await openSheet();
    for (const name of ["Bench Press", "Row"]) {
      await user.click(within(within(sheet).getByRole("group", { name })).getByRole("button", { name: "Leave out of this workout" }));
    }
    expect(within(sheet).getByText("At least one exercise has to go to Hevy.")).toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Continue" })).toBeDisabled();
  });

  it("code review 9: a template read that fails says so, with Try again", async () => {
    setup();
    server.use(http.get("https://api.hevyapp.com/v1/exercise_templates", () => HttpResponse.json({ error: "down" }, { status: 503 })));
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Row" });
    await user.click(within(card).getByRole("button", { name: "Pick a Hevy exercise" }));
    expect(await within(card).findByText("Hevy is having trouble right now. Try again later.")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("Cancel returns focus to Send to Hevy and writes nothing", async () => {
    const s = setup();
    const { sheet, user } = await openSheet();
    await user.click(within(sheet).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Match exercises for Hevy" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Send to Hevy" })));
    expect(s.patches).toEqual([]);
    expect(s.hevy.calls.filter((c) => c.op !== "list")).toEqual([]);
  });
});

describe("17.10 AC15, AC7 — Match for Hevy's row (Review Focus 5)", () => {
  it("the row holds exactly Cancel then Continue; the card buttons stay in the body; the heading still takes focus", async () => {
    setup();
    const { sheet } = await openSheet();
    await waitFor(() => expect(document.activeElement).toBe(within(sheet).getByRole("heading", { name: "Match exercises for Hevy" })));
    expect(sheetRow().getAllByRole("button").map((b) => b.textContent)).toEqual(["Cancel", "Continue"]);
    const card = within(sheetBody()).getByRole("group", { name: "Row" });
    for (const name of ["Pick a Hevy exercise", "Leave out of this workout"]) expect(within(card).getByRole("button", { name })).toBeInTheDocument();
    expect(within(sheetBody()).queryByRole("button", { name: "Continue" })).toBeNull();
  });

  it("every exercise left out: the reason is the row's status line", async () => {
    const base = sendFixture();
    setupSendScreen(auth, { detail: base.detail, mapping: { pairs: [], sectionRules: [] } });
    server.use(templatesHandler(TEMPLATES));
    const { sheet, user } = await openSheet();
    for (const name of ["Bench Press", "Row"]) {
      await user.click(within(within(sheet).getByRole("group", { name })).getByRole("button", { name: "Leave out of this workout" }));
    }
    expect(sheetRow().getByText("At least one exercise has to go to Hevy.")).toBeInTheDocument();
  });

  it("a failed save is the row's notice", async () => {
    const s = setup();
    s.failPatch(429);
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Row" });
    await user.click(within(card).getByRole("button", { name: "Pick a Hevy exercise" }));
    await user.click(await within(card).findByRole("button", { name: "Bent Over Row (Barbell) · Weight & reps" }));
    await user.click(sheetRow().getByRole("button", { name: "Continue" }));
    expect(await findSheetError()).toHaveTextContent(/\S/);
  });
});

describe("20.2 AC14 — Create in Hevy", () => {
  it("17.7 AC7 — the Hevy type is drawn by Select, inside its label", async () => {
    setup({ calories: true });
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    const select = within(card).getByRole("combobox", { name: "Hevy type" });
    expect(select).toHaveDisplayValue("Reps only");
    expect(select.closest("label")).not.toBeNull();
    expect(select.parentElement?.tagName).toBe("SPAN");
    expect(select.parentElement?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });

  it("prefills the title and type, creates nothing until the confirm, then exactly one create (a double click too)", async () => {
    const s = setup({ calories: true });
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(within(card).getByRole("textbox", { name: "Title" })).toHaveValue("Echo Bike (calories)");
    expect(within(card).getByRole("combobox", { name: "Hevy type" })).toHaveDisplayValue("Reps only");
    expect(within(card).getAllByRole("option").map((o) => o.textContent)).toEqual(["Reps only"]);
    expect(within(card).getByText("Hevy can't edit or delete an exercise after it's created. Check the details.")).toBeInTheDocument();
    expect(s.hevy.calls.filter((c) => c.op === "template")).toEqual([]);
    const confirm = within(card).getByRole("button", { name: "Create in Hevy" });
    act(() => {
      confirm.click();
      confirm.click();
    });
    expect(await within(card).findByText("Created in Hevy.")).toBeInTheDocument();
    expect(s.hevy.calls.filter((c) => c.op === "template")).toHaveLength(1);
    await user.click(within(sheet).getByRole("button", { name: "Continue" }));
    await within(await screen.findByRole("region", { name: "Hevy" })).findByText(/^Sent to Hevy · /);
    // Saved as soon as Hevy made it (final review I4), and again with Continue: the same pair both times.
    const pair = { upsert: [{ hevyTemplateId: "t1", hevyTitle: "Echo Bike (calories)", hevyType: "reps_only", role: "exercise", exerciseId: EXERCISE_B, measureRule: "calories_as_reps", exportAs: true }] };
    expect(s.patches).toEqual([pair, pair]);
  });

  it("final review I4: a created exercise is saved at once; Change then Create reuses it; Cancel can't orphan it", async () => {
    const s = setup({ calories: true });
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await within(card).findByText("Created in Hevy.");
    await waitFor(() => expect(s.patches).toHaveLength(1));
    await user.click(within(card).getByRole("button", { name: "Change" }));
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(await within(card).findByText("Created in Hevy.")).toBeInTheDocument();
    expect(s.hevy.calls.filter((c) => c.op === "template")).toHaveLength(1);
    await user.click(within(sheet).getByRole("button", { name: "Cancel" }));
    expect((s.patches[0] as { upsert: { hevyTemplateId: string }[] }).upsert[0]!.hevyTemplateId).toBe("t1");
  });

  it("minor 259: after a lost create reply the card offers Check Hevy, not Create; the check finds it and pairs it", async () => {
    const s = setup({ calories: true });
    s.hevy.fail("template", "network");
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(await within(card).findByText("Not sure whether Hevy created it. Check Hevy before creating it again.")).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Create in Hevy" })).toBeNull();
    // Hevy did make it: the refreshed template list now holds it.
    server.use(templatesHandler([...TEMPLATES, { id: "t9", title: "Echo Bike (calories)", type: "reps_only", is_custom: true }]));
    await user.click(within(card).getByRole("button", { name: "Check Hevy" }));
    expect(await within(card).findByText("Created in Hevy.")).toBeInTheDocument();
    expect(s.hevy.calls.filter((c) => c.op === "template")).toHaveLength(1);
  });

  it("minor 259: the check looks for the title that was sent, even after the field is edited", async () => {
    const s = setup({ calories: true });
    s.hevy.fail("template", "network");
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await within(card).findByRole("button", { name: "Check Hevy" });
    await user.clear(within(card).getByRole("textbox", { name: "Title" }));
    await user.type(within(card).getByRole("textbox", { name: "Title" }), "Something Else");
    server.use(templatesHandler([...TEMPLATES, { id: "t9", title: "Echo Bike (calories)", type: "reps_only", is_custom: true }]));
    await user.click(within(card).getByRole("button", { name: "Check Hevy" }));
    expect(await within(card).findByText("Created in Hevy.")).toBeInTheDocument();
    expect(s.hevy.calls.filter((c) => c.op === "template")).toHaveLength(1);
  });

  it("minor 259: a check that doesn't find it gives Create back", async () => {
    const s = setup({ calories: true });
    s.hevy.fail("template", "5xx");
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await user.click(await within(card).findByRole("button", { name: "Check Hevy" }));
    expect(await within(card).findByRole("button", { name: "Create in Hevy" })).toBeEnabled();
    expect(within(card).queryByText("Not sure whether Hevy created it. Check Hevy before creating it again.")).toBeNull();
    expect(s.hevy.calls.filter((c) => c.op === "template")).toHaveLength(1);
  });

  it("code review 1/2: a Hevy exercise with that title already listed blocks a create", async () => {
    setup({ calories: true });
    server.use(templatesHandler([...TEMPLATES, { id: "t9", title: "Echo Bike (calories)", type: "reps_only", is_custom: true }]));
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(await within(card).findByText("Hevy already has an exercise with this title. Pick it instead.")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Create in Hevy" })).toBeDisabled();
  });

  it("the custom exercise limit says so and returns the card to its choices", async () => {
    const s = setup({ calories: true });
    s.hevy.fail("template", "403-limit");
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(await within(card).findByText("Your Hevy account has reached its custom exercise limit.")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Pick a Hevy exercise" })).toBeInTheDocument();
  });

  it("a refusal shows the static sentence, keeps the draft, and is not retried", async () => {
    const s = setup({ calories: true });
    s.hevy.fail("template", "400");
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await user.clear(within(card).getByRole("textbox", { name: "Title" }));
    await user.type(within(card).getByRole("textbox", { name: "Title" }), "Echo Bike Cals");
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(await within(card).findByText(hevyFailureSentence("rejected"))).toBeInTheDocument();
    expect(within(card).getByRole("textbox", { name: "Title" })).toHaveValue("Echo Bike Cals");
    expect(within(card).getByRole("button", { name: "Create in Hevy" })).toBeEnabled();
    expect(s.hevy.calls.filter((c) => c.op === "template")).toHaveLength(1);
  });
});

describe("minor 500 — a card's own button is Back; the sheet's Cancel is the only Cancel", () => {
  it("minor 500: in pick mode the dialog holds one Cancel, the row's, and Back returns the card to its choices, search kept", async () => {
    const s = setup();
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Row" });
    await user.click(within(card).getByRole("button", { name: "Pick a Hevy exercise" }));
    await user.type(within(card).getByRole("searchbox", { name: "Search Hevy exercises" }), "row");
    expect(within(sheet).getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
    expect(sheetRow().getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Back" }));
    expect(within(card).getByRole("button", { name: "Pick a Hevy exercise" })).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Create in Hevy" })).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Leave out of this workout" })).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Match exercises for Hevy" })).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Pick a Hevy exercise" }));
    expect(within(card).getByRole("searchbox", { name: "Search Hevy exercises" })).toHaveValue("row");
    expect(s.patches).toEqual([]);
  });

  it("minor 500: in create mode the same, and Back keeps the edited title", async () => {
    const s = setup({ calories: true });
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(within(sheet).getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
    expect(sheetRow().getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    await user.clear(within(card).getByRole("textbox", { name: "Title" }));
    await user.type(within(card).getByRole("textbox", { name: "Title" }), "Echo Bike Cals");
    await user.click(within(card).getByRole("button", { name: "Back" }));
    expect(within(card).queryByRole("textbox", { name: "Title" })).toBeNull();
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(within(card).getByRole("textbox", { name: "Title" })).toHaveValue("Echo Bike Cals");
    expect(s.hevy.calls.filter((c) => c.op === "template")).toEqual([]);
  });
});

describe("20.2 AC14 (#445) — a card is locked while its create runs", () => {
  function gate() {
    let open!: () => void;
    const held = new Promise<void>((resolve) => (open = resolve));
    return { held, open };
  }

  it("while Hevy's create runs, the card's button is busy and its Back, title and type are disabled; another card is not", async () => {
    const g = gate();
    setup({ calories: true, unpaired: true, holdTemplate: g.held });
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    const confirm = within(card).getByRole("button", { name: "Create in Hevy" });
    await user.click(confirm);
    await waitFor(() => expect(confirm).toHaveAttribute("aria-busy", "true"));
    expect(confirm).toBeDisabled();
    expect(within(card).getByRole("button", { name: "Back" })).toBeDisabled();
    expect(within(card).getByRole("textbox", { name: "Title" })).toBeDisabled();
    expect(within(card).getByRole("combobox", { name: "Hevy type" })).toBeDisabled();
    const other = within(sheet).getByRole("group", { name: "Bench Press" });
    expect(within(other).getByRole("button", { name: "Pick a Hevy exercise" })).toBeEnabled();
    act(() => g.open());
    expect(await within(card).findByText("Created in Hevy.")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Change" })).toBeEnabled();
  });

  it("a limit reply after the hold returns the card to its choices, unlocked (minor 1098)", async () => {
    const g = gate();
    const s = setup({ calories: true, holdTemplate: g.held });
    s.hevy.fail("template", "403-limit");
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    const confirm = within(card).getByRole("button", { name: "Create in Hevy" });
    await user.click(confirm);
    await waitFor(() => expect(confirm).toHaveAttribute("aria-busy", "true"));
    act(() => g.open());
    expect(await within(card).findByText("Your Hevy account has reached its custom exercise limit.")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Pick a Hevy exercise" })).toBeEnabled();
    // Minor 1098: Create again shows the lock gone: the step's Back, title, type and button are all live.
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(within(card).getByRole("button", { name: "Back" })).toBeEnabled();
    expect(within(card).getByRole("textbox", { name: "Title" })).toBeEnabled();
    expect(within(card).getByRole("combobox", { name: "Hevy type" })).toBeEnabled();
    const again = within(card).getByRole("button", { name: "Create in Hevy" });
    expect(again).toBeEnabled();
    expect(again).not.toHaveAttribute("aria-busy");
  });

  it("while Check Hevy reads Hevy's list, Check Hevy is busy and the card's Back is disabled (minors 1096, 1097)", async () => {
    const s = setup({ calories: true });
    s.hevy.fail("template", "network");
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    const check = await within(card).findByRole("button", { name: "Check Hevy" });
    // The create's lock lifted when its request failed, so the check below starts from an unlocked card.
    expect(check).toBeEnabled();
    expect(check).not.toHaveAttribute("aria-busy");
    expect(within(card).getByRole("button", { name: "Back" })).toBeEnabled();
    const list = heldCalls();
    server.use(templatesHandler(TEMPLATES, { wait: list.wait }));
    await user.click(check);
    await waitFor(() => expect(check).toHaveAttribute("aria-busy", "true"));
    expect(within(card).getByRole("button", { name: "Back" })).toBeDisabled();
    // Minor 1096: the title and type are locked too.
    expect(within(card).getByRole("textbox", { name: "Title" })).toBeDisabled();
    expect(within(card).getByRole("combobox", { name: "Hevy type" })).toBeDisabled();
    // Minor 1097: the read answers, finds nothing, and the lock is seen lifting (Note 2: Check Hevy gives way to Create).
    await waitFor(() => expect(list.count()).toBe(1));
    act(() => list.release(0));
    const create = await within(card).findByRole("button", { name: "Create in Hevy" });
    expect(create).toBeEnabled();
    expect(create).not.toHaveAttribute("aria-busy");
    expect(within(card).getByRole("button", { name: "Back" })).toBeEnabled();
    expect(within(card).getByRole("textbox", { name: "Title" })).toBeEnabled();
    expect(within(card).getByRole("combobox", { name: "Hevy type" })).toBeEnabled();
  });

  it("minor 1099: the sheet closed while a create is held still saves the pair, with no report and no alert", async () => {
    const g = heldCalls();
    const s = setup({ calories: true, holdTemplate: g.wait });
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await waitFor(() => expect(g.count()).toBe(1));
    await user.click(sheetRow().getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Match exercises for Hevy" })).toBeNull());
    act(() => g.release(0));
    await waitFor(() => expect(s.patches).toHaveLength(1));
    expect(s.patches[0]).toEqual({ upsert: [expect.objectContaining({ exerciseId: EXERCISE_B, hevyTemplateId: "t1" })] });
    // Review Focus 3: a create that lands after the sheet closed throws, alerts and reports nothing.
    expect(observability.reportError).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("minor 1099: two cards held at once each unlock with their own reply", async () => {
    const g = heldCalls();
    const s = setup({ calories: true, unpaired: true, holdTemplate: g.wait });
    const { sheet, user } = await openSheet();
    const echo = within(sheet).getByRole("group", { name: "Echo Bike" });
    const bench = within(sheet).getByRole("group", { name: "Bench Press" });
    await user.click(within(echo).getByRole("button", { name: "Create in Hevy" }));
    const echoConfirm = within(echo).getByRole("button", { name: "Create in Hevy" });
    await user.click(echoConfirm);
    await waitFor(() => expect(g.count()).toBe(1));
    await user.click(within(bench).getByRole("button", { name: "Create in Hevy" }));
    const benchConfirm = within(bench).getByRole("button", { name: "Create in Hevy" });
    await user.click(benchConfirm);
    await waitFor(() => expect(g.count()).toBe(2));
    expect(echoConfirm).toHaveAttribute("aria-busy", "true");
    expect(benchConfirm).toHaveAttribute("aria-busy", "true");

    act(() => g.release(1));
    expect(await within(bench).findByText("Created in Hevy.")).toBeInTheDocument();
    expect(echoConfirm).toHaveAttribute("aria-busy", "true");
    expect(within(echo).getByRole("button", { name: "Back" })).toBeDisabled();
    expect(within(echo).getByRole("textbox", { name: "Title" })).toBeDisabled();

    act(() => g.release(0));
    expect(await within(echo).findByText("Created in Hevy.")).toBeInTheDocument();
    expect(s.hevy.calls.filter((c) => c.op === "template")).toHaveLength(2);
  });
});

describe("20.2 AC14 (#446) — a card with a choice shows no error", () => {
  const LIMIT = "Your Hevy account has reached its custom exercise limit.";

  async function hitLimit(opts: { unpaired?: boolean } = {}) {
    const s = setup({ calories: true, unpaired: opts.unpaired });
    s.hevy.fail("template", "403-limit");
    const view = await openSheet();
    const card = within(view.sheet).getByRole("group", { name: "Echo Bike" });
    await view.user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await view.user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(await within(card).findByText(LIMIT)).toBeInTheDocument();
    return { ...view, card };
  }

  it("after the limit, a pick hides the limit sentence and Change shows it again", async () => {
    const { card, user } = await hitLimit();
    await user.click(within(card).getByRole("button", { name: "Pick a Hevy exercise" }));
    await user.click(await within(card).findByRole("button", { name: /^Burpee/ }));
    expect(within(card).getByText("Paired with Burpee")).toBeInTheDocument();
    expect(within(card).queryByText(LIMIT)).toBeNull();
    expect(within(card).queryByRole("alert")).toBeNull();
    await user.click(within(card).getByRole("button", { name: "Change" }));
    expect(within(card).getByText(LIMIT)).toBeInTheDocument();
  });

  it("minor 1105: a pick on another card leaves this card's limit sentence up", async () => {
    const { sheet, card, user } = await hitLimit({ unpaired: true });
    const bench = within(sheet).getByRole("group", { name: "Bench Press" });
    await user.click(within(bench).getByRole("button", { name: "Pick a Hevy exercise" }));
    await user.click(await within(bench).findByRole("button", { name: /^Bent Over Row/ }));
    expect(within(bench).getByText("Paired with Bent Over Row (Barbell)")).toBeInTheDocument();
    expect(within(card).getByText(LIMIT)).toBeInTheDocument();
    expect(within(card).getByRole("alert")).toBeInTheDocument();
  });

  it("after the limit, Leave out hides the limit sentence", async () => {
    const { card, user } = await hitLimit();
    await user.click(within(card).getByRole("button", { name: "Leave out of this workout" }));
    expect(within(card).getByText("Left out of this workout.")).toBeInTheDocument();
    expect(within(card).queryByText(LIMIT)).toBeNull();
  });

  it("after an unclear create, a pick hides 'Not sure…' and Change brings it back beside the choices", async () => {
    const s = setup({ calories: true });
    s.hevy.fail("template", "network");
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(await within(card).findByText(NOT_SURE)).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Back" }));
    await user.click(within(card).getByRole("button", { name: "Pick a Hevy exercise" }));
    await user.click(await within(card).findByRole("button", { name: /^Burpee/ }));
    expect(within(card).getByText("Paired with Burpee")).toBeInTheDocument();
    expect(within(card).queryByText(NOT_SURE)).toBeNull();
    await user.click(within(card).getByRole("button", { name: "Change" }));
    expect(within(card).getByText(NOT_SURE)).toBeInTheDocument();
    // minor 1104 (owner call 6): opening Create keeps the unsure reason above Check Hevy.
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(within(card).getByRole("button", { name: "Check Hevy" })).toBeInTheDocument();
    expect(within(card).getByText(NOT_SURE)).toBeInTheDocument();
  });
});

describe("20.2 AC14, minor 1104 — after Change, Create keeps the unsure reason", () => {
  it("minor 1104: an unclear create, Back, a pick, Change and Create in Hevy still show 'Not sure…' above Check Hevy", async () => {
    const s = setup({ calories: true });
    s.hevy.fail("template", "network");
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(await within(card).findByText(NOT_SURE)).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Back" }));
    await user.click(within(card).getByRole("button", { name: "Pick a Hevy exercise" }));
    await user.click(await within(card).findByRole("button", { name: /^Burpee/ }));
    await user.click(within(card).getByRole("button", { name: "Change" }));
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(within(card).getByText(NOT_SURE)).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Check Hevy" })).toBeInTheDocument();
  });
});

describe("20.2 AC14, minor 1126 — Create and Check Hevy say why", () => {
  it("minor 1126: a title already in the cached list describes the disabled Create at mount", async () => {
    setup({ calories: true });
    server.use(templatesHandler([...TEMPLATES, { id: "t9", title: "Echo Bike (calories)", type: "reps_only", is_custom: true }]));
    const { sheet, user, queryClient } = await openSheet();
    await waitFor(() => expect(queryClient.getQueryState(HEVY_KEYS.templates)?.status).toBe("success"));
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    const create = within(card).getByRole("button", { name: "Create in Hevy" });
    expect(create).toBeDisabled();
    expect(create).toHaveAccessibleDescription(ALREADY);
  });

  it("minor 1126: Check Hevy is described by the unsure sentence", async () => {
    const s = setup({ calories: true });
    s.hevy.fail("template", "network");
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(await within(card).findByText(NOT_SURE)).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Check Hevy" })).toHaveAccessibleDescription(NOT_SURE);
  });

  it("Review Focus 2: Create has no description while the title is free, and gains the line when the fresh read finds it", async () => {
    setup({ calories: true });
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    const create = within(card).getByRole("button", { name: "Create in Hevy" });
    expect(create).not.toHaveAttribute("aria-describedby");
    server.use(templatesHandler([...TEMPLATES, { id: "t9", title: "Echo Bike (calories)", type: "reps_only", is_custom: true }]));
    await user.click(create);
    await waitFor(() => expect(within(card).getByRole("button", { name: "Create in Hevy" })).toHaveAccessibleDescription(ALREADY));
  });
});

describe("20.2 AC14, minor 1148 — a template read canceled elsewhere is not a failure", () => {
  it("minor 1148: Create's fresh read canceled: no report, no sentence, the step stays and unlocks", async () => {
    const s = setup({ calories: true });
    const { sheet, user, queryClient } = await openSheet();
    await waitFor(() => expect(queryClient.getQueryState(HEVY_KEYS.templates)?.status).toBe("success"));
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    const list = heldCalls();
    server.use(templatesHandler(TEMPLATES, { wait: list.wait }));
    const confirm = within(card).getByRole("button", { name: "Create in Hevy" });
    await user.click(confirm);
    await waitFor(() => expect(list.count()).toBe(1));
    act(() => queryClient.removeQueries({ queryKey: HEVY_KEYS.templates }));
    await waitFor(() => expect(confirm).not.toHaveAttribute("aria-busy"));
    act(() => {
      for (let i = 0; i < list.count(); i += 1) list.release(i);
    });
    expect(observability.reportError).not.toHaveBeenCalled();
    expect(within(card).queryByRole("alert")).toBeNull();
    expect(within(card).getByRole("button", { name: "Create in Hevy" })).toBeEnabled();
    expect(within(card).getByRole("textbox", { name: "Title" })).toBeEnabled();
    expect(s.hevy.calls.filter((c) => c.op === "template")).toEqual([]);
  });

  it("Review Focus 1: Check Hevy's read canceled: the reason stays, Check Hevy is back, nothing is reported", async () => {
    const s = setup({ calories: true });
    s.hevy.fail("template", "network");
    const { sheet, user, queryClient } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(await within(card).findByText(NOT_SURE)).toBeInTheDocument();
    await waitFor(() => expect(queryClient.getQueryState(HEVY_KEYS.templates)?.status).toBe("success"));
    const list = heldCalls();
    server.use(templatesHandler(TEMPLATES, { wait: list.wait }));
    const check = within(card).getByRole("button", { name: "Check Hevy" });
    await user.click(check);
    await waitFor(() => expect(list.count()).toBe(1));
    act(() => queryClient.removeQueries({ queryKey: HEVY_KEYS.templates }));
    await waitFor(() => expect(check).not.toHaveAttribute("aria-busy"));
    act(() => {
      for (let i = 0; i < list.count(); i += 1) list.release(i);
    });
    expect(check).toBeEnabled();
    expect(within(card).getByText(NOT_SURE)).toBeInTheDocument();
    expect(within(card).getAllByRole("alert")).toHaveLength(1);
    expect(within(card).queryByText(hevyFailureSentence("unexpected_reply"))).toBeNull();
    expect(observability.reportError).not.toHaveBeenCalled();
  });
});

describe("20.2 AC20, minor 1149 — the sheet's own pair saves report a failed PATCH", () => {
  async function continueFails(status: number | "malformed") {
    const s = setup();
    s.failPatch(status);
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Row" });
    await user.click(within(card).getByRole("button", { name: "Pick a Hevy exercise" }));
    await user.click(await within(card).findByRole("button", { name: "Bent Over Row (Barbell) · Weight & reps" }));
    await user.click(within(sheet).getByRole("button", { name: "Continue" }));
    expect(await findSheetError()).toHaveTextContent(/\S/);
  }

  it("minor 1149: Continue's PATCH gets a reply the app can't read: the sentence shows and one report goes out, as the ApiError", async () => {
    await continueFails("malformed");
    expect(observability.reportError.mock.calls).toEqual([[expect.any(ApiError), { source: "hevy-send", op: "mapping-patch" }]]);
    expect((observability.reportError.mock.calls[0]![0] as ApiError).status).toBe(200);
  });

  it("refactor 2 PR 3a final review: Continue's PATCH gets a 409: the sentence shows and nothing is reported (no 4xx, the send's rule)", async () => {
    await continueFails(409);
    expect(observability.reportError).not.toHaveBeenCalled();
  });

  it("refactor 2 PR 3a §3.4: Continue's PATCH gets a 500: the sentence shows and nothing is reported", async () => {
    await continueFails(500);
    expect(observability.reportError).not.toHaveBeenCalled();
  });

  async function failedTook() {
    const s = setup({ calories: true });
    // A reply the app can't read, so the failed save is reported (a 4xx or 5xx from this app's API is not: refactor 2 PR 3a).
    s.failPatch("malformed");
    const view = await openSheet();
    const card = within(view.sheet).getByRole("group", { name: "Echo Bike" });
    await view.user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await view.user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await within(card).findByText("Created in Hevy.");
    await waitFor(() => expect(observability.reportError).toHaveBeenCalledTimes(1));
    return { ...view, s, card };
  }

  it("minor 1149: the created exercise's save gets a reply the app can't read: one report, and the card shows nothing new", async () => {
    const { card } = await failedTook();
    expect(observability.reportError.mock.calls[0]).toEqual([expect.any(ApiError), { source: "hevy-send", op: "mapping-patch" }]);
    expect(within(card).queryByRole("alert")).toBeNull();
    expect(within(card).getByText("Created in Hevy.")).toBeInTheDocument();
  });

  it("Review Focus 5: after that failed save, Continue saves the pair again", async () => {
    const { s, sheet, user } = await failedTook();
    await user.click(within(sheet).getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(s.patches).toHaveLength(2));
    expect(s.patches[1]).toEqual({ upsert: [expect.objectContaining({ exerciseId: EXERCISE_B, hevyTemplateId: "t1" })] });
  });
});

describe("minor 1004 — a fresh read that fails before the create is a plain failure", () => {
  it("minor 1004: the network sentence shows, Create is still offered, Check Hevy isn't, and nothing was sent to Hevy", async () => {
    const s = setup({ calories: true });
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    server.use(http.get(HEVY_TEMPLATES_URL, () => HttpResponse.error()));
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(await within(card).findByText(hevyFailureSentence("network"))).toBeInTheDocument();
    expect(within(card).queryByText(NOT_SURE)).toBeNull();
    expect(within(card).getByRole("button", { name: "Create in Hevy" })).toBeEnabled();
    expect(within(card).queryByRole("button", { name: "Check Hevy" })).toBeNull();
    expect(s.hevy.calls.filter((c) => c.op === "template")).toEqual([]);
  });
});

describe("minor 1101 — 'already has' is announced", () => {
  it("minor 1101: the fresh read finds the title; the line shows inside a status region mounted before the tap, Create is off, nothing is sent", async () => {
    const s = setup({ calories: true });
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    const status = within(card).getByRole("status");
    expect(within(status).queryByText(ALREADY)).toBeNull();
    server.use(templatesHandler([...TEMPLATES, { id: "t9", title: "Echo Bike (calories)", type: "reps_only", is_custom: true }]));
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(await within(status).findByText(ALREADY)).toBeInTheDocument();
    expect(status).toHaveAttribute("aria-atomic", "false");
    expect(within(card).getByRole("button", { name: "Create in Hevy" })).toBeDisabled();
    expect(s.hevy.calls.filter((c) => c.op === "template")).toEqual([]);
  });
});

describe("minor 1106 — a failed Check Hevy keeps the unsure reason", () => {
  async function failedCheck() {
    const s = setup({ calories: true });
    s.hevy.fail("template", "network");
    const view = await openSheet();
    const card = within(view.sheet).getByRole("group", { name: "Echo Bike" });
    await view.user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await view.user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(await within(card).findByText(NOT_SURE)).toBeInTheDocument();
    server.use(http.get(HEVY_TEMPLATES_URL, () => HttpResponse.error()));
    await view.user.click(within(card).getByRole("button", { name: "Check Hevy" }));
    return { ...view, s, card };
  }

  it("minor 1106: the reason stays and the check's sentence shows; after Back, a pick and Change, only the reason shows", async () => {
    const { s, card, user } = await failedCheck();
    expect(await within(card).findByText(hevyFailureSentence("network"))).toBeInTheDocument();
    expect(within(card).getByText(NOT_SURE)).toBeInTheDocument();
    // Minor 1003: the failed check sent nothing; the only create is the first one.
    expect(s.hevy.calls.filter((c) => c.op === "template")).toHaveLength(1);
    server.use(templatesHandler(TEMPLATES));
    await user.click(within(card).getByRole("button", { name: "Back" }));
    await user.click(within(card).getByRole("button", { name: "Pick a Hevy exercise" }));
    await user.click(await within(card).findByRole("button", { name: /^Burpee/ }));
    expect(within(card).getByText("Paired with Burpee")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Change" }));
    expect(within(card).getByText(NOT_SURE)).toBeInTheDocument();
    expect(within(card).queryByText(hevyFailureSentence("network"))).toBeNull();
  });

  it("Review Focus 3: a failed check, then a check that finds it: the line goes, the card pairs, and Change shows no reason", async () => {
    const { card, user } = await failedCheck();
    expect(await within(card).findByText(hevyFailureSentence("network"))).toBeInTheDocument();
    server.use(templatesHandler([...TEMPLATES, { id: "t9", title: "Echo Bike (calories)", type: "reps_only", is_custom: true }]));
    await user.click(within(card).getByRole("button", { name: "Check Hevy" }));
    expect(await within(card).findByText("Created in Hevy.")).toBeInTheDocument();
    expect(within(card).queryByText(hevyFailureSentence("network"))).toBeNull();
    await user.click(within(card).getByRole("button", { name: "Change" }));
    expect(within(card).queryByText(NOT_SURE)).toBeNull();
  });
});

describe("minors 872, 1006 — the sheet's Hevy failures are reported by one rule", () => {
  async function unsureCard() {
    const s = setup({ calories: true });
    s.hevy.fail("template", "network");
    const view = await openSheet();
    const card = within(view.sheet).getByRole("group", { name: "Echo Bike" });
    await view.user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await view.user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(await within(card).findByText(NOT_SURE)).toBeInTheDocument();
    return { ...view, s, card };
  }

  it("minor 1006: a Check Hevy whose list read gets a 503 is reported once, tagged check-template", async () => {
    const { card, user } = await unsureCard();
    server.use(http.get(HEVY_TEMPLATES_URL, () => HttpResponse.json({ error: "down" }, { status: 503 })));
    await user.click(within(card).getByRole("button", { name: "Check Hevy" }));
    expect(await within(card).findByText(hevyFailureSentence("server"))).toBeInTheDocument();
    expect(observability.reportError.mock.calls).toEqual([[expect.any(HevyError), { source: "hevy-send", op: "check-template" }]]);
    expect((observability.reportError.mock.calls[0]![0] as HevyError).kind).toBe("server");
  });

  it("minor 872: a create that gets a 5xx is reported as a HevyError tagged create-template", async () => {
    const s = setup({ calories: true });
    s.hevy.fail("template", "5xx");
    const view = await openSheet();
    const card = within(view.sheet).getByRole("group", { name: "Echo Bike" });
    await view.user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await view.user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(await within(card).findByText(NOT_SURE)).toBeInTheDocument();
    expect(observability.reportError.mock.calls).toEqual([[expect.any(HevyError), { source: "hevy-send", op: "create-template" }]]);
  });

  it("Review Focus 1: a Check Hevy that fails on the network is not reported", async () => {
    const { card, user } = await unsureCard();
    server.use(http.get(HEVY_TEMPLATES_URL, () => HttpResponse.error()));
    await user.click(within(card).getByRole("button", { name: "Check Hevy" }));
    expect(await within(card).findByText(hevyFailureSentence("network"))).toBeInTheDocument();
    expect(observability.reportError).not.toHaveBeenCalled();
  });
});

describe("minor 890 — the Pick step's search box is the app's SearchInput", () => {
  it("minor 890: the box has the shared look and the placeholder", async () => {
    setup();
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Row" });
    await user.click(within(card).getByRole("button", { name: "Pick a Hevy exercise" }));
    const box = within(card).getByRole("searchbox", { name: "Search Hevy exercises" });
    expect(box).toHaveAttribute("placeholder", "Search Hevy exercises…");
    expect(box).toHaveClass(searchStyles.search!);
  });
});

describe("minor 1229 — a canceled read keeps the card's sentence", () => {
  async function holdAndCancel(view: { queryClient: import("@tanstack/react-query").QueryClient; user: { click: (el: Element) => Promise<void> } }, button: HTMLElement) {
    const list = heldCalls();
    server.use(templatesHandler(TEMPLATES, { wait: list.wait }));
    await view.user.click(button);
    await waitFor(() => expect(list.count()).toBe(1));
    act(() => view.queryClient.removeQueries({ queryKey: HEVY_KEYS.templates }));
    await waitFor(() => expect(button).not.toHaveAttribute("aria-busy"));
    act(() => {
      for (let i = 0; i < list.count(); i += 1) list.release(i);
    });
  }

  it("minor 1229: a failed Check Hevy's sentence stays through a canceled check", async () => {
    const s = setup({ calories: true });
    s.hevy.fail("template", "network");
    const view = await openSheet();
    const card = within(view.sheet).getByRole("group", { name: "Echo Bike" });
    await view.user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await view.user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(await within(card).findByText(NOT_SURE)).toBeInTheDocument();
    server.use(http.get(HEVY_TEMPLATES_URL, () => HttpResponse.error()));
    await view.user.click(within(card).getByRole("button", { name: "Check Hevy" }));
    expect(await within(card).findByText(hevyFailureSentence("network"))).toBeInTheDocument();
    await holdAndCancel(view, within(card).getByRole("button", { name: "Check Hevy" }));
    expect(within(card).getByText(hevyFailureSentence("network"))).toBeInTheDocument();
    expect(within(card).getByText(NOT_SURE)).toBeInTheDocument();
  });

  it("minor 1229: a failed Create's sentence stays through a canceled Create", async () => {
    setup({ calories: true });
    const view = await openSheet();
    const card = within(view.sheet).getByRole("group", { name: "Echo Bike" });
    await view.user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    server.use(http.get(HEVY_TEMPLATES_URL, () => HttpResponse.error()));
    await view.user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(await within(card).findByText(hevyFailureSentence("network"))).toBeInTheDocument();
    await holdAndCancel(view, within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(within(card).getByText(hevyFailureSentence("network"))).toBeInTheDocument();
  });
});

describe("minor 1230 — Pick doesn't show the unsure reason", () => {
  it("minor 1230: Pick hides 'Not sure…', and Back shows it again", async () => {
    const s = setup({ calories: true });
    s.hevy.fail("template", "network");
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(await within(card).findByText(NOT_SURE)).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Back" }));
    await user.click(within(card).getByRole("button", { name: "Pick a Hevy exercise" }));
    expect(await within(card).findByRole("button", { name: /^Burpee/ })).toBeInTheDocument();
    expect(within(card).queryByText(NOT_SURE)).toBeNull();
    await user.click(within(card).getByRole("button", { name: "Back" }));
    expect(within(card).getByText(NOT_SURE)).toBeInTheDocument();
  });

  it("minor 1230: the limit sentence still shows in Pick (only the unsure reason hides)", async () => {
    const LIMIT = "Your Hevy account has reached its custom exercise limit.";
    const s = setup({ calories: true });
    s.hevy.fail("template", "403-limit");
    const { sheet, user } = await openSheet();
    const card = within(sheet).getByRole("group", { name: "Echo Bike" });
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    await user.click(within(card).getByRole("button", { name: "Create in Hevy" }));
    expect(await within(card).findByText(LIMIT)).toBeInTheDocument();
    // The limit puts the card back on its choices (`createLimited`), so Pick is one tap away.
    await user.click(within(card).getByRole("button", { name: "Pick a Hevy exercise" }));
    expect(await within(card).findByRole("button", { name: /^Burpee/ })).toBeInTheDocument();
    expect(within(card).getByText(LIMIT)).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Back" }));
    expect(within(card).getByText(LIMIT)).toBeInTheDocument();
  });
});
