import type { PlannedSet, SectionTimer } from "@sin/core";
import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { auth } from "../../test/authStub";
import { setDockForm } from "../../test/desktop";
import { card } from "../../test/sessionHelpers";
import { cssRuleBody, found, readSource } from "../../test/sourceScan";
import { makeSet, type ExerciseSpec } from "../../test/workoutFixtures";
import { cleanupApp, startLiveSession } from "../../test/workoutHarness";

const read = (path: string): string => readSource(import.meta.url, path);

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  setDockForm("full");
});
afterEach(() => cleanupApp());

const planned = (n: number): PlannedSet[] => Array.from({ length: n }, () => ({ setType: "working", repsLow: 5, repsHigh: 5, weight: 100, weightUnit: "kg" }));

function slot(): HTMLElement {
  const el = document.querySelector<HTMLElement>("[data-dock-slot]");
  if (el === null) throw new Error("no dock slot");
  return el;
}
const rowBoxes = (scope: ParentNode = document) => scope.querySelectorAll("[data-row-box]");

async function docked(exercise: ExerciseSpec) {
  const app = await startLiveSession(auth, { exercises: [exercise] });
  const panel = await within(slot()).findByRole("form");
  return { ...app, panel: within(panel), panelEl: panel };
}

describe("17.9 §5.2 — option B in the dock", () => {
  it("17.9 §5.2: weight × reps: two rows, each with its caption inside", async () => {
    const { panel, panelEl } = await docked({ modality: "weight_reps", name: "Bench", plannedSets: planned(3) });
    expect(rowBoxes(panelEl)).toHaveLength(2);
    expect(panel.getByRole("group", { name: "Weight · kg" })).toBeInTheDocument();
    expect(panel.getByLabelText("Reps", { selector: "input" }).closest("[data-row-box]")).not.toBeNull();
  });
});

describe("17.9 AC13 — every measure in the dock", () => {
  it("17.9 AC13: a duration is one Time row, its group named Time, Minutes and Seconds inside the box with min and s", async () => {
    const { panel, panelEl } = await docked({ modality: "duration", name: "Plank" });
    expect(rowBoxes(panelEl)).toHaveLength(1);
    const group = panel.getByRole("group", { name: "Time" });
    const box = within(group).getByLabelText("Minutes").closest<HTMLElement>("[data-row-box]");
    expect(box).not.toBeNull();
    expect(within(box!).getByLabelText("Seconds")).toBeInTheDocument();
    expect(within(box!).getByText("Time")).toBeInTheDocument();
    expect(within(box!).getByText("min")).toBeInTheDocument();
    expect(within(box!).getByText("s")).toBeInTheDocument();
  });

  it("17.9 AC13, #519: a carry's Distance has no group; its weight keeps one", async () => {
    const { panel, panelEl } = await docked({ modality: "weight_distance", name: "Farmer carry" });
    expect(rowBoxes(panelEl)).toHaveLength(2);
    const distance = panel.getByLabelText(/^Distance/, { selector: "input" });
    expect(distance.closest("[data-row-box]")).not.toBeNull();
    expect(distance.closest("[role='group']")).toBeNull();
    expect(panel.getByRole("group", { name: "Weight · kg" })).toBeInTheDocument();
  });

  it("17.9 AC13: Calories keeps its group, named with its unit", async () => {
    const { panel, panelEl } = await docked({ modality: "calories", name: "Echo bike" });
    expect(rowBoxes(panelEl)).toHaveLength(1);
    expect(panel.getByRole("group", { name: "Calories · cal" })).toBeInTheDocument();
  });
});

describe("17.9 AC8 — the stacked look stays everywhere else", () => {
  it("17.9 AC8: the inline panel draws no row box", async () => {
    setDockForm("inline");
    await startLiveSession(auth, { exercises: [{ modality: "weight_reps", name: "Bench", plannedSets: planned(3) }] });
    expect(rowBoxes()).toHaveLength(0);
  });

  it("17.9 AC8, AC21: docked, a logged row loads into the dock (Phase B), not the stacked sheet, and the dock's edit keeps the row boxes", async () => {
    const { user } = await docked({ modality: "weight_reps", name: "Bench", sets: [makeSet({ setNumber: 1, weight: 60, weightKg: 60, weightUnit: "kg", reps: 5 })] });
    await user.click(within(card("Bench")).getByRole("button", { name: /60 kg × 5/ }));
    const edit = await within(slot()).findByRole("form", { name: "Edit set 1 of Bench" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(rowBoxes(edit).length).toBeGreaterThan(0);
  });

  it("17.9 AC8: the result sheet keeps its stacked steppers", async () => {
    const amrap: SectionTimer = { format: "amrap", capSeconds: 720 };
    const { user } = await startLiveSession(auth, {
      detail: {
        sections: [{ name: "Main", timer: amrap }],
        exercises: [{ modality: "weight_reps", name: "Main lift", sectionIndex: 0, sets: [makeSet({ setNumber: 1 })] }],
      },
    });
    await within(slot()).findByRole("form");
    await user.click(screen.getByRole("button", { name: "Log result for Main" }));
    const dialog = await screen.findByRole("dialog", { name: "Log result" });
    expect(rowBoxes(dialog)).toHaveLength(0);
  });
});

describe("minor 1358 — a tap on the Time caption focuses Minutes", () => {
  it("minor 1358: the caption is Minutes' label to click, while Minutes, Seconds and the Time group keep their names", async () => {
    const { panel, user } = await docked({ modality: "duration", name: "Plank" });
    await user.click(panel.getByText("Time"));
    expect(panel.getByRole("textbox", { name: "Minutes" })).toHaveFocus();
    expect(panel.getByRole("group", { name: "Time" })).toBeInTheDocument();
    expect(panel.getByRole("textbox", { name: "Seconds" })).toHaveAccessibleName("Seconds");
  });
});

describe("17.9 AC7 — the compact form", () => {
  const entryCss = read("./EntryRow.module.css");
  const dockCss = read("./Dock.module.css");

  it("17.9 AC7: the compact dock marks its panel, and the full dock marks its own", async () => {
    setDockForm("compact");
    const { panelEl } = await docked({ modality: "weight_reps", name: "Bench", plannedSets: planned(3) });
    expect(panelEl).toHaveAttribute("data-dock-form", "compact");
    expect(slot().querySelector("[data-dock]")).toHaveAttribute("data-dock", "compact");
  });

  it("17.9 AC7: the inline panel carries no dock form, so its markup is today's", async () => {
    setDockForm("inline");
    await startLiveSession(auth, { exercises: [{ modality: "weight_reps", name: "Bench", plannedSets: planned(3) }] });
    expect(within(card("Bench")).getByRole("form")).not.toHaveAttribute("data-dock-form");
  });

  it("17.9 AC7: compact puts the name and the set line on one line, and its rows are the compact height", () => {
    expect(cssRuleBody(entryCss, '.row[data-dock-form="compact"] .labelRow')).toMatch(/flex-direction:\s*row/);
    expect(cssRuleBody(entryCss, '.row[data-dock-form="compact"]')).toMatch(/--dock-row:\s*var\(--dock-row-height-compact\)/);
  });

  // Review (the screens run): the box's input was one line tall (42 px) inside the 56–60 px box, a small target, and a
  // tap on the box's top or bottom band did nothing.
  it("17.9 AC7: a row box's input fills the box's height (every measure, the duration's two included), so the target is the box", () => {
    expect(cssRuleBody(read("./NumberStepper.module.css"), ".box .rowInput")).toMatch(/align-self:\s*stretch/);
    expect(cssRuleBody(read("./SetFields.module.css"), ".durationRowPair")).toMatch(/align-self:\s*stretch/);
  });

  it("17.9 AC7: on a narrow phone the compact line shrinks the set line before the name; nothing is pushed off the line", () => {
    const setLine = cssRuleBody(entryCss, '.row[data-dock-form="compact"] .setLine');
    expect(setLine).toMatch(/flex:\s*0 1 auto/);
    expect(setLine).toMatch(/min-width:\s*0/);
    expect(setLine).toMatch(/text-overflow:\s*ellipsis/);
    const name = cssRuleBody(entryCss, '.row[data-dock-form="compact"] .exerciseName');
    expect(name).toMatch(/flex:\s*0 1 auto/);
    expect(name).toMatch(/min-width:\s*var\(--dock-name-min-width\)/);
  });

  it("17.9 AC7: an empty status line takes no room in the compact dock; the full dock keeps 17.4's reserved line", () => {
    expect(cssRuleBody(dockCss, '.dock[data-dock="compact"] [data-session-status]:empty')).toMatch(/display:\s*none/);
    expect(dockCss).not.toMatch(/\.dock\[data-dock="full"\][^{]*session-status/);
  });
});

// The screens run's zoom pass (144% text, the compact dock): the weight box gave its caption and unit their width and
// left the input 7 px, so "47.5" was hidden and the box a small target. Every part of the box is rem, so large text
// grows the content but not the box; below 12rem the caption and unit sit on the box's top edge and the figure takes the
// box's whole width under them. All three share one grid cell, so the input still fills the box (the target is the box)
// and a 320 px phone's compact row stays 56 px (the second run: a second grid row made it 65).
describe("17.9 AC13 — a narrow row box puts its caption and unit above the figure", () => {
  const css = read("./NumberStepper.module.css");
  const narrow = () => found(/@container row-box \(width < 12rem\) \{([\s\S]*?)\n\}/.exec(css)?.[1], "@container row-box (width < 12rem)");
  const ruleIn = (block: string, selector: string) => found(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`).exec(block)?.[1], selector);

  it("the box is its own row-box container", () => {
    expect(cssRuleBody(css, ".box")).toMatch(/container:\s*row-box \/ inline-size/);
  });

  it("below 12rem the caption and the unit sit at the top of the one cell, and a tap on the unit reaches the input", () => {
    // The box's own children only: the duration's pair holds its own `.rowUnit`s ("min", "s"), and the full run's
    // desktop dock (two measures side by side, each box narrow) stacked both in one column over the Seconds input.
    for (const selector of [".box > .caption", ".box > .rowUnit"]) {
      const rule = ruleIn(narrow(), selector);
      expect(rule).toMatch(/grid-row:\s*1;/);
      expect(rule).toMatch(/align-self:\s*start/);
    }
    expect(ruleIn(narrow(), ".box > .rowUnit")).toMatch(/pointer-events:\s*none/);
    expect(narrow()).not.toMatch(/^\s*\.(caption|rowUnit)\s*\{/m);
  });

  it("below 12rem the figure (or the duration's pair) fills the whole box, padded below the caption's line, on a tight line", () => {
    const figure = ruleIn(narrow(), ".box > :nth-child(2)");
    expect(figure).toMatch(/grid-column:\s*1 \/ -1/);
    expect(figure).toMatch(/grid-row:\s*1;/);
    expect(figure).toMatch(/align-self:\s*stretch/);
    expect(figure).toMatch(/padding-top:\s*calc\(var\(--font-size-sm\) \* var\(--line-height\)\)/);
    expect(figure).toMatch(/line-height:\s*1;/);
  });

  // The desktop run: two measures side by side make each box narrow, and with the padding on the duration's pair its
  // Minutes and Seconds were 37 px tall in a 58 px box (small targets). The pair takes none; its fields and units do.
  it("below 12rem the duration's pair passes the padding to its fields and units, so each field still fills the box", () => {
    expect(ruleIn(narrow(), ".box > :not(input):nth-child(2)")).toMatch(/padding-top:\s*0/);
    expect(ruleIn(narrow(), ".box > :not(input):nth-child(2) > *")).toMatch(/padding-top:\s*calc\(var\(--font-size-sm\) \* var\(--line-height\)\)/);
  });
});
