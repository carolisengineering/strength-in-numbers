// Workouts accessibility, the live session screen (refactor 2 PR 8a: split from a11y.test.tsx by area).
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { makeSet, makeWorkoutDetail } from "../../test/workoutFixtures";
import { createWorkoutFake, problemResponse } from "../../test/workoutFake";
import { prepareApp, renderApp, startLiveSession } from "../../test/workoutHarness";
import { card, finishButton, linkToggleQuery, logButton, makeCurrent, openSetOptions, optionsButton, showLinks } from "../../test/sessionHelpers";
import { expectNoAxeViolations } from "../../test/axe";
import { hasTapTarget, stripTsComments } from "../../test/sourceScan";
import { auth } from "../../test/authStub";
import { css, setup, registerA11ySetup } from "./a11y.shared";

registerA11ySetup();

// ---- source checks: every interactive control is at least --tap-target-min tall (04.1 AC2's technique) ----
const tsx = import.meta.glob(["./*.tsx", "!./*.test.tsx"], { query: "?raw", import: "default", eager: true }) as Record<
  string,
  string
>;

describe("AC33 — tap targets", () => {
  it.each([
    ["./ExerciseCard.module.css", ".set"],
    ["./SetFields.module.css", ".input"],
    ["../../ui/Segmented.module.css", ".option"], // units and set type (Spec 17.7)
    ["../../ui/BackLink.module.css", ".back"], // the summary's back link (#107)
    ["../../ui/Button.module.css", ".button"],
    ["../../ui/Sheet.module.css", ".close"],
  ])("%s %s carries min-height: var(--tap-target-min)", (file, selector) => {
    expect(hasTapTarget(css[file], selector)).toBe(true);
  });

  it("the Field wrapper sizes every input, select and textarea inside it", () => {
    expect(hasTapTarget(css["../../ui/Field.module.css"], ".field :where(input, select, textarea)")).toBe(true);
  });

  it("no raw interactive element in the feature is left unstyled (it would have no tap-target class)", () => {
    const unstyled: string[] = [];
    for (const [path, source] of Object.entries(tsx)) {
      for (const [tag] of stripTsComments(source).matchAll(/<(?:button|select|input|summary|Link|a)\b(?:=>|[^>])*>/g)) {
        if (!/className=/.test(tag)) unstyled.push(`${path}: ${tag.slice(0, 60)}`);
      }
    }
    expect(unstyled).toEqual([]);
  });
});

describe("AC33 — accessibility and one-handed layout (component level)", () => {
  it("every input, select and textarea has a programmatic label", async () => {
    const { user } = await setup();
    // Spec 17.1 AC23 / 17.7: set type and the units sit behind "More"; open it so they are still checked.
    await openSetOptions(user, card("X"));

    const controls = document.querySelectorAll("input, select, textarea");
    // Spec 17.1 AC9: collapsed rows mount no inputs, so only the current card (X) counts.
    expect(controls.length).toBeGreaterThan(3);
    for (const control of controls) expect(control).toHaveAccessibleName();
  });

  it("field error text is an alert tied to its input (client validation; 06.2 queues server errors on the row)", async () => {
    const { user } = await setup();
    const row = within(screen.getByRole("article", { name: "X" }));
    const weight = row.getByLabelText("Weight");
    await user.clear(weight);
    await user.type(weight, "abc");
    await user.tab();

    expect(weight).toHaveAttribute("aria-invalid", "true");
    const describedBy = weight.getAttribute("aria-describedby")!;
    const message = document.getElementById(describedBy.split(" ")[0]!)!;
    expect(message.closest("[role='alert']")).not.toBeNull();
    expect(weight).toHaveAccessibleDescription(message.textContent!);
  });

  it("each entry row has a polite live region for the 'Set N logged' announcement", async () => {
    const { user } = await setup();

    // One per card; Spec 17.1 AC9: only the current card mounts an entry row, so visit each.
    for (const name of ["X", "Y"]) {
      await makeCurrent(user, name);
      const regions = within(screen.getByRole("article", { name })).getAllByRole("status");
      expect(regions.length).toBeGreaterThanOrEqual(1);
      for (const region of regions) expect(region).toHaveAttribute("role", "status");
    }
  });

  it("a flagged set is announced as needing data, not conveyed by colour only", async () => {
    const { user } = await setup();
    await user.click(finishButton());
    await user.click(within(screen.getByRole("dialog", { name: "Finish workout?" })).getByRole("button", { name: "Finish" }));

    const flagged = await screen.findByRole("button", { name: /Needs data/ });
    expect(flagged).toHaveTextContent("Needs data");
    expect(flagged).toHaveAttribute("data-needs-data", "true");
  });

  it("the sticky action bar sits above the shell navigation, and holds the current exercise's Log button", async () => {
    const { user } = await setup();

    const bar = screen.getByTestId("session-bar");
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(bar.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    for (const name of ["X", "Y"]) {
      await makeCurrent(user, name);
      // Spec 17.1 AC25: Log moved from the entry row to the bar.
      expect(bar).toContainElement(logButton(name));
    }
  });
});

describe("10.1 AC27 — session supersets, accessibly", () => {
  it("grouped card name, real toggle buttons with aria-pressed and both names, cap reason described, bracket hidden, tap-target buttons", async () => {
    const names = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"];
    const groups = [1, 1, 1, 1, 2, 2, 2, 2, 2, null];
    const fake = createWorkoutFake({
      active: makeWorkoutDetail({
        exercises: names.map((name, i) => ({ modality: "weight_reps" as const, name, supersetGroup: groups[i] ?? null, targetSets: i === 0 ? 3 : null })),
      }),
    });
    prepareApp({ auth, fake });
    const { user } = renderApp("/app/workouts");
    await screen.findByRole("heading", { name: "Workout" });

    expect(screen.getByRole("article", { name: "A, superset 1, 3 sets" })).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "E, superset 2" })).toBeInTheDocument();
    await showLinks(user); // Spec 17.7 AC19: the toggles are in the current card's Options
    const linked = screen.getByRole("button", { name: linkToggleQuery("A", "B") });
    expect(linked.tagName).toBe("BUTTON");
    expect(linked).toHaveAttribute("aria-pressed", "true");
    await makeCurrent(user, /^I,/); // Spec 17.1 AC16: toggles show only for the current card
    await showLinks(user);
    expect(screen.getByRole("button", { name: linkToggleQuery("I", "J") })).toHaveAttribute("aria-pressed", "false");
    await makeCurrent(user, /^D,/);
    await showLinks(user);
    const capped = screen.getByRole("button", { name: linkToggleQuery("D", "E") });
    expect(capped).toBeDisabled();
    expect(document.getElementById(capped.getAttribute("aria-describedby")!)).toHaveTextContent("A superset can have up to 8 exercises");
    const brackets = document.querySelectorAll("[data-bracket]");
    expect(brackets.length).toBeGreaterThan(0);
    for (const el of brackets) expect(el).toHaveAttribute("aria-hidden", "true");
    for (const button of screen.getAllByRole("button", { name: /^Superset / })) expect(button.className).toMatch(/_button_/);
  });
});

describe("10.2 AC34 — the entry-row label", () => {
  it("is plain text in the form; the form keeps its accessible name", async () => {
    await setup();
    const form = screen.getByRole("form", { name: "Log a set of X" });
    const label = within(form).getByText(/^Set \d+/);
    // Spec 17.8 AC5: the set label is a span in the set line's paragraph, beside the target.
    expect(label.closest("p")).not.toBeNull();
    expect(label).not.toHaveAttribute("role");
    expect(label.closest("p")).not.toHaveAttribute("role");
  });
});

function sessionWithSections() {
  return startLiveSession(auth, {
    detail: {
      routineName: "Push B",
      routineNotes: "Keep it short",
      sections: [{ name: "Warm-up", notes: "5 min rower" }, { name: "Main" }],
      exercises: [
        { modality: "weight_reps", name: "Bench press", sectionIndex: 1, supersetGroup: 1 },
        { modality: "weight_reps", name: "Row", sectionIndex: 1, supersetGroup: 1 },
      ],
    },
  });
}

describe("10.3 AC37 — accessibility (component level): session", () => {
  it("each section is a region named by its heading; heading, note, then the cards read in that order", async () => {
    await sessionWithSections();
    const main = screen.getByRole("region", { name: "Main" });
    const heading = within(main).getByRole("heading", { level: 2, name: "Main" });
    const cards = within(main).getAllByRole("article");
    for (const card of cards) expect(heading.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const warm = screen.getByRole("region", { name: "Warm-up" });
    expect(within(warm).getByRole("heading", { level: 2 }).compareDocumentPosition(within(warm).getByText("5 min rower")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("the routine-note toggle has aria-expanded and a name that includes its target", async () => {
    const { user } = await sessionWithSections();
    const toggle = screen.getByRole("button", { name: "Hide routine note" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await user.click(toggle);
    expect(screen.getByRole("button", { name: "Show routine note" })).toHaveAttribute("aria-expanded", "false");
  });

  it("controls name their target ('Edit note for Bench press'); a disabled Move says why in text, not a tooltip", async () => {
    const { user } = await sessionWithSections();
    await user.click(optionsButton("Bench press, superset 1"));
    expect(screen.getByRole("button", { name: "Add note for Bench press" })).toBeInTheDocument(); // Spec 17.7 AC20: in Options
    const up = within(screen.getByRole("article", { name: /^Bench press/ })).getByRole("button", { name: "Move up" });
    expect(up).toBeDisabled();
    expect(up).toHaveAccessibleDescription("First exercise in this section");
    expect(up).not.toHaveAttribute("title");
  });

  it("every input, select and textarea has a programmatic label", async () => {
    await sessionWithSections();
    for (const control of document.querySelectorAll("input, select, textarea")) expect(control).toHaveAccessibleName();
  });
});

describe("17.1 AC38 — no bare button names on the session screen", () => {
  function three() {
    return startLiveSession(auth, {
      detail: {
        exercises: [
          { modality: "weight_reps", name: "Bench", sets: [makeSet({ setNumber: 1 })] },
          { modality: "bodyweight_reps", name: "Pull-up" },
          { modality: "weight_reps", name: "Row" },
        ],
      },
    });
  }
  const names = () => screen.getAllByRole("button").map((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim());

  it("every visible button name is unique or carries its exercise", async () => {
    const { user } = await three();
    await user.click(screen.getByRole("button", { name: "Options for Bench" }));
    await user.click(screen.getByRole("button", { name: /^More set options for / }));
    await user.click(screen.getByRole("button", { name: "Workout menu" }));
    const all = names();
    for (const bare of ["Options", "Log set", "More", "Edit", "Discard"]) expect(all).not.toContain(bare);
    const repeated = all.filter((n, i) => all.indexOf(n) !== i);
    // The open Workout menu's item and the list end's Finish workout (AC30, AC33) open the same dialog: one action,
    // one name (WCAG 3.2.4 consistent identification), so that pair is the only repeat allowed without an exercise.
    const sameAction = ["Finish workout"];
    expect(repeated.filter((n) => !sameAction.includes(n) && !["Bench", "Pull-up", "Row"].some((e) => n.includes(e)))).toEqual([]);
  });

  it("the steppers say what they step, by the draft's unit", async () => {
    await three();
    expect(screen.getByRole("button", { name: /^\u22122\.5 kg, decrease weight for / })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^\+2\.5 kg, increase weight for / })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^\u22121, decrease reps for / })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^\+1, increase reps for / })).toBeInTheDocument();
  });

  it("a failed row's actions name the set and the exercise", async () => {
    const { fake, user } = await three();
    fake.failNext({ method: "POST", path: /\/sets$/ }, () => problemResponse(422, "validation-error", { errors: [{ path: "weight", message: "Too heavy" }] }));
    await user.click(logButton("Bench"));
    expect(await screen.findByRole("button", { name: "Edit set 2 of Bench" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Discard set 2 of Bench" })).toBeInTheDocument();
    // The sync line's Discard says what it throws away (no bare "Discard" on the session screen).
    expect(within(screen.getByTestId("sync-status")).getByRole("button", { name: "Discard 1 set that couldn't be saved" })).toBeInTheDocument();
  });
});

describe("10.6 AC25 — section controls, accessibly", () => {
  function liveWithSections() {
    return startLiveSession(auth, {
      detail: {
        sections: [{ name: "Warm-up", notes: "5 min rower" }, { name: "Cooldown", addedInWorkout: true }],
        exercises: [
          { modality: "weight_reps", name: "Row Erg", sectionIndex: 0, supersetGroup: 1 },
          { modality: "weight_reps", name: "Squat", sectionIndex: 0, supersetGroup: 1 },
          { modality: "weight_reps", name: "Bench", sectionIndex: null, sets: [makeSet({ setNumber: 1 })] },
        ],
      },
    });
  }

  it("headings: each section a region named by its h2, Edit names unique per section; the empty line, the line and the list end are present", async () => {
    await liveWithSections();
    const edits = screen.getAllByRole("button", { name: /^Edit section / });
    expect(edits.map((b) => b.getAttribute("aria-label"))).toEqual(["Edit section Warm-up", "Edit section Cooldown"]);
    for (const name of ["Warm-up", "Cooldown"]) {
      const region = screen.getByRole("region", { name });
      expect(within(region).getByRole("button", { name: `Edit section ${name}` })).toBeInTheDocument();
    }
    expect(within(screen.getByRole("region", { name: "Cooldown" })).getByText("No exercises yet.")).toBeInTheDocument();
    expect(screen.getByText("Cooldown", { selector: "strong" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add section" })).toBeEnabled();
  });

  it("the New section sheet: a labeled dialog, labeled fields, the hint linked, a field error announced and linked", async () => {
    const { user } = await liveWithSections();
    await user.click(screen.getByRole("button", { name: "Add section" }));
    const dialog = screen.getByRole("dialog", { name: "New section" });
    for (const control of dialog.querySelectorAll("input, textarea")) expect(control).toHaveAccessibleName();
    expect(within(dialog).getByLabelText("Note")).toHaveAccessibleDescription("Anything beyond sets and reps.");
    await user.click(within(dialog).getByRole("button", { name: "Add section" }));
    const error = within(dialog).getByText("Enter a name.");
    expect(error).toHaveAttribute("role", "alert");
    expect(within(dialog).getByLabelText("Name").getAttribute("aria-describedby")?.split(" ")).toContain(error.id);
  });

  it("Options: the Section select is labeled and the superset line is linked to it", async () => {
    const { user } = await liveWithSections();
    await makeCurrent(user, /^Row Erg/);
    await user.click(optionsButton(/^Row Erg/));
    const select = within(card(/^Row Erg/)).getByRole("combobox", { name: "Section" });
    expect(select).toHaveAccessibleDescription("Changing the section takes it out of its superset.");
  });

  it("the remove confirm focuses Cancel; success is announced in the status line, never as an alert", async () => {
    const { user } = await liveWithSections();
    await user.click(screen.getByRole("button", { name: "Edit section Cooldown" }));
    await user.click(within(screen.getByRole("dialog", { name: "Edit section" })).getByRole("button", { name: "Remove section" }));
    const confirm = screen.getByRole("dialog", { name: "Remove Cooldown?" });
    expect(within(confirm).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(within(confirm).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.getByTestId("session-announcement")).toHaveTextContent("Section removed"));
    expect(screen.getByTestId("session-announcement")).toHaveAttribute("role", "status");
    expect(screen.queryAllByRole("alert").filter((a) => /Section/.test(a.textContent ?? ""))).toEqual([]);
  });

  it.each([
    ["../../ui/Select.module.css", ".wrap .select"], // the Section picker is a Select (Spec 17.7)
    ["./sections/SectionSheet.module.css", ".input"],
  ])("%s %s carries min-height: var(--tap-target-min)", (file, selector) => {
    expect(hasTapTarget(css[file], selector)).toBe(true);
  });
});

// Spec 17.7 AC23: the decluttered card is axe-clean with its Options (Move, Remove, Add note, both Superset
// toggles) and its panel's More open, in both themes.
describe("17.7 AC23 — the live card with Options and More open, axe", () => {
  afterEach(() => document.documentElement.removeAttribute("data-theme"));
  async function live() {
    const fake = createWorkoutFake({
      active: makeWorkoutDetail({
        exercises: [
          { modality: "weight_reps", name: "A", supersetGroup: 1 },
          { modality: "weight_reps", name: "B", supersetGroup: 1, notes: "Pause" },
          { modality: "weight_reps", name: "C" },
        ],
      }),
    });
    prepareApp({ auth, fake });
    const app = renderApp("/app/workouts");
    await screen.findByRole("heading", { name: "Workout" });
    await makeCurrent(app.user, /^B,/);
    return app;
  }

  it.each(["light", "dark"])("Options open (%s)", async (theme) => {
    document.documentElement.setAttribute("data-theme", theme);
    const { user } = await live();
    await user.click(optionsButton(/^B,/));
    expect(screen.getByRole("button", { name: "Edit note for B" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: linkToggleQuery("A", "B") })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: linkToggleQuery("B", "C") })).toBeInTheDocument();
    await expectNoAxeViolations(document.body);
  });

  it.each(["light", "dark"])("More open (%s)", async (theme) => {
    document.documentElement.setAttribute("data-theme", theme);
    const { user } = await live();
    await openSetOptions(user, screen.getByRole("article", { name: /^B,/ }));
    await expectNoAxeViolations(document.body);
  });
});
