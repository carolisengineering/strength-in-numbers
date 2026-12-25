import type { PlannedSet, RoundTime, SectionTimer } from "@sin/core";
import { act, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A held log, so a test can change the mode between the tap and the log's success (Review focus 3). Everything else
// about the mutation is real.
const hold = vi.hoisted(() => ({ gate: null as Promise<void> | null }));
vi.mock("./useWorkoutMutations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./useWorkoutMutations")>();
  return {
    ...actual,
    useCreateSet: () => {
      const real = actual.useCreateSet();
      return {
        ...real,
        mutateAsync: async (variables: Parameters<typeof real.mutateAsync>[0]) => {
          if (hold.gate) await hold.gate;
          return real.mutateAsync(variables);
        },
      };
    },
  };
});

import { auth } from "../../test/authStub";
import { setDockForm } from "../../test/desktop";
import { stubOnline } from "../../test/onlineStub";
import { quiet } from "../../test/quiet";
import { card, logButton, restBetweenSets, setPosts } from "../../test/sessionHelpers";
import { cssRuleBody, readSource } from "../../test/sourceScan";
import { makeSet, type ExerciseSpec } from "../../test/workoutFixtures";
import actionBarStyles from "../../ui/ActionBar.module.css";
import { cleanupApp, deferred, startLiveSession } from "../../test/workoutHarness";

const scroll = vi.fn();
beforeEach(() => {
  Element.prototype.scrollIntoView = scroll;
  scroll.mockReset();
  hold.gate = null;
  setDockForm("full");
});
afterEach(() => cleanupApp());

const online = stubOnline();

const planned = (n: number, weight = 100, reps = 5): PlannedSet[] =>
  Array.from({ length: n }, () => ({ setType: "working", repsLow: reps, repsHigh: reps, weight, weightUnit: "kg" }));
const ex = (name: string, o: Partial<ExerciseSpec> = {}): ExerciseSpec => ({ modality: "weight_reps", name, ...o });

const slot = (): HTMLElement => {
  const el = document.querySelector<HTMLElement>("[data-dock-slot]");
  if (el === null) throw new Error("no dock slot");
  return el;
};
const dockPanel = () => within(slot()).getByRole("form");
const bar = () => screen.getByTestId("session-bar");
const precedes = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const increaseWeight = (scope: HTMLElement) => within(scope).getByRole("button", { name: /increase weight/ });

async function setup(exercises: ExerciseSpec[]) {
  const app = await startLiveSession(auth, { exercises });
  scroll.mockClear();
  return app;
}

describe("17.9 AC10, AC5 — the panel and the bar are in the slot", () => {
  it("17.9 AC10: the current card draws no panel; the slot draws it, then the bar", async () => {
    await setup([ex("A", { plannedSets: planned(3) }), ex("B")]);
    const panel = await within(slot()).findByRole("form");
    expect(within(card("A")).queryByRole("form")).toBeNull();
    expect(slot().contains(bar())).toBe(true);
    expect(screen.getByRole("main").contains(bar())).toBe(false);
    expect(precedes(panel, bar())).toBe(true);
  });

  it("17.9 AC5: label, measures, Warm-up and More, the status line, then Log", async () => {
    await setup([ex("A", { plannedSets: planned(3) })]);
    const panel = await within(slot()).findByRole("form");
    const order = [
      within(panel).getByText("A"),
      within(panel).getByLabelText("Weight"),
      within(panel).getByLabelText("Reps"),
      within(panel).getByRole("button", { name: /^Warm-up for / }),
      within(panel).getByRole("button", { name: /^More set options for / }),
      screen.getByTestId("session-status"),
      logButton("A"),
    ];
    for (let i = 1; i < order.length; i++) expect(precedes(order[i - 1]!, order[i]!), `item ${i}`).toBe(true);
  });

  it("17.9 AC10: the dock's panel still publishes the bar's action (Log names the exercise and its values)", async () => {
    await setup([ex("A", { plannedSets: planned(3, 60, 8) })]);
    await within(slot()).findByRole("form");
    expect(logButton("A")).toHaveTextContent("Log 60 × 8");
  });
});

describe("minor 1352 — opening docked reveals the current card", () => {
  // Not `setup()`: it clears the scroll spy after the screen opens, and the open's reveal is what's checked here.
  const opening = [ex("First", { plannedSets: planned(1), sets: [makeSet({ setNumber: 1 })] }), ex("Second", { plannedSets: planned(3) })];

  it("minor 1352: docked, the open scrolls the current card's heading into view, nearest", async () => {
    await startLiveSession(auth, { exercises: opening });
    const heading = within(card("Second")).getByRole("heading", { name: "Second" });
    const at = scroll.mock.contexts.indexOf(heading);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(scroll.mock.calls[at]).toEqual([{ block: "nearest" }]);
  });

  it("minor 1352: inline, the open still reveals the card's panel", async () => {
    setDockForm("inline");
    await startLiveSession(auth, { exercises: opening });
    expect(scroll.mock.contexts).toContain(within(card("Second")).getByRole("form"));
  });
});

describe("minor 1356 — the dock is a named region holding the panel and the bar", () => {
  it("minor 1356: a region named Current set contains the panel and Log", async () => {
    await setup([ex("A", { plannedSets: planned(3) })]);
    const region = screen.getByRole("region", { name: "Current set" });
    expect(region.contains(dockPanel())).toBe(true);
    expect(region.contains(logButton("A"))).toBe(true);
  });
});

describe("17.9 AC8 — the inline fallback is today's screen", () => {
  it("17.9 AC8: below 38.5rem tall the card draws its panel and the slot stays empty", async () => {
    setDockForm("inline");
    await setup([ex("A", { plannedSets: planned(3) })]);
    expect(within(card("A")).getByRole("form")).toBeInTheDocument();
    expect(slot().childElementCount).toBe(0);
    expect(screen.getByRole("main").contains(bar())).toBe(true);
  });

  it("17.9 AC8: the compact form docks too", async () => {
    setDockForm("compact");
    await setup([ex("A", { plannedSets: planned(3) })]);
    expect(await within(slot()).findByRole("form")).toBeInTheDocument();
    expect(within(card("A")).queryByRole("form")).toBeNull();
  });
});

describe("17.9 AC9 — a mode change keeps the draft", () => {
  it("17.9 AC9: a typed weight moves with the panel from the dock to the card and back", async () => {
    const { user } = await setup([ex("A", { plannedSets: planned(3) })]);
    await user.click(increaseWeight(await within(slot()).findByRole("form")));
    expect(within(dockPanel()).getByLabelText("Weight")).toHaveValue("102.5");
    act(() => setDockForm("inline"));
    expect(within(within(card("A")).getByRole("form")).getByLabelText("Weight")).toHaveValue("102.5");
    act(() => setDockForm("full"));
    expect(within(dockPanel()).getByLabelText("Weight")).toHaveValue("102.5");
  });

  it("17.9 AC9: an untouched draft re-seeds from the plan in the new place", async () => {
    await setup([ex("A", { plannedSets: planned(3, 80) })]);
    await within(slot()).findByRole("form");
    act(() => setDockForm("inline"));
    expect(within(within(card("A")).getByRole("form")).getByLabelText("Weight")).toHaveValue("80");
  });

  it("17.9 AC9: a mode change while a log is in flight posts the set once, even with a second tap inside 600 ms", async () => {
    const { user, fake } = await setup([ex("A", { plannedSets: planned(3) })]);
    await within(slot()).findByRole("form");
    const gate = deferred<void>();
    hold.gate = gate.promise;
    await user.click(logButton("A"));
    act(() => setDockForm("inline"));
    await user.click(logButton("A"));
    hold.gate = null;
    gate.resolve();
    await quiet();
    expect(setPosts(fake)).toHaveLength(1);
  });
});

describe("17.9 AC11 — one button element", () => {
  it("17.9 AC11: the last planned set's log turns the same element into Finish, with focus kept; the panel offers Log extra set", async () => {
    const { user } = await setup([ex("A", { plannedSets: planned(1) })]);
    await within(slot()).findByRole("form");
    const button = logButton("A");
    await user.click(button);
    await waitFor(() => expect(within(bar()).getByRole("button", { name: "Finish workout" })).toBe(button));
    expect(button).toHaveFocus();
    expect(within(slot()).getByRole("button", { name: /^Log extra set/ })).toBeInTheDocument();
  });

  it("17.9 AC11: with no exercise, the slot holds only the bar", async () => {
    await setup([]);
    await waitFor(() => expect(within(bar()).getByRole("button", { name: "Add exercise" })).toBeInTheDocument());
    expect(slot().contains(bar())).toBe(true);
    expect(within(slot()).queryByRole("form")).toBeNull();
  });
});

describe("17.9 AC12 — superset alternation", () => {
  it("17.9 AC12: a log moves the dock to the partner, keeps focus on Log, and expands the partner's card", async () => {
    const { user } = await setup([ex("A", { supersetGroup: 1, plannedSets: planned(3) }), ex("B", { supersetGroup: 1, plannedSets: planned(3) })]);
    await within(slot()).findByRole("form");
    const button = logButton("A");
    await user.click(button);
    await waitFor(() => expect(logButton("B")).toBe(button));
    expect(button).toHaveFocus();
    expect(dockPanel()).toHaveAccessibleName(/B/);
    const heading = within(card(/^B\b/)).getByRole("heading", { level: 2 });
    expect(within(heading).queryByRole("button")).toBeNull();
  });
});

describe("17.9 AC12 — an Enter log from the dock hands focus on", () => {
  it("17.9 AC12: logging by Enter in a dock field, then advancing, focuses the new current card's heading (17.1)", async () => {
    const { user } = await setup([ex("A", { plannedSets: planned(1) }), ex("B", { plannedSets: planned(2) })]);
    const reps = within(await within(slot()).findByRole("form")).getByLabelText("Reps", { selector: "input" });
    await user.type(reps, "{Enter}");
    await waitFor(() => expect(logButton("B")).toBeInTheDocument());
    await waitFor(() => expect(within(card("B")).getByRole("heading", { level: 2 })).toHaveFocus());
  });

  it("17.9 AC12: in a superset too, focus goes to the partner's heading, never to the page", async () => {
    const { user } = await setup([ex("A", { supersetGroup: 1, plannedSets: planned(3) }), ex("B", { supersetGroup: 1, plannedSets: planned(3) })]);
    const reps = within(await within(slot()).findByRole("form")).getByLabelText("Reps", { selector: "input" });
    await user.type(reps, "{Enter}");
    await waitFor(() => expect(logButton("B")).toBeInTheDocument());
    await waitFor(() => expect(within(card(/^B\b/)).getByRole("heading", { level: 2 })).toHaveFocus());
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe("17.9 AC20 — Undo in the dock", () => {
  const firstSet = () => makeSet({ setNumber: 1, weight: 47.5, weightKg: 47.5, weightUnit: "kg", reps: 6 });

  it("17.9 AC20: the offer sits in the dock's status row, and its restore reaches the dock's panel", async () => {
    const { user } = await setup([ex("A", { sets: [firstSet()] })]);
    await user.click(increaseWeight(await within(slot()).findByRole("form")));
    await user.click(logButton("A"));
    const undo = await within(slot()).findByRole("button", { name: /^Undo set / });
    expect(within(bar()).getByTestId("session-status").parentElement?.contains(undo)).toBe(true);
    await user.click(undo);
    await waitFor(() => expect(screen.getByTestId("session-status").textContent).toBe("Set 2 undone"));
    expect(within(dockPanel()).getByLabelText("Weight")).toHaveValue("50");
    expect(within(card("A")).queryByRole("form")).toBeNull();
  });

  it("17.9 AC20: focus in the dock's panel when Undo moves to another exercise goes to Log, not the page (17.5 AC13)", async () => {
    const { user } = await setup([ex("A", { supersetGroup: 1, plannedSets: planned(3) }), ex("B", { supersetGroup: 1, plannedSets: planned(3) })]);
    await within(slot()).findByRole("form");
    await user.click(logButton("A"));
    await waitFor(() => expect(logButton("B")).toBeInTheDocument());
    act(() => within(dockPanel()).getByLabelText("Reps", { selector: "input" }).focus());
    await user.click(await within(slot()).findByRole("button", { name: /^Undo set / }));
    await waitFor(() => expect(logButton("A")).toBeInTheDocument());
    expect(logButton("A")).toHaveFocus();
  });
});

describe("17.9 AC17 — no scroll after a log", () => {
  const scrolled = () => scroll.mock.contexts as unknown[];

  it("17.9 AC17: a log scrolls neither the panel, nor Log, nor anything else", async () => {
    const { user, fake } = await setup([ex("A", { plannedSets: planned(3) }), ex("B")]);
    await within(slot()).findByRole("form");
    scroll.mockClear();
    await user.click(logButton("A"));
    await waitFor(() => expect(setPosts(fake)).toHaveLength(1));
    await quiet();
    expect(scroll).not.toHaveBeenCalled();
  });

  it("17.9 AC17: an advance still reveals the new current card's heading in the list (17.1 AC11)", async () => {
    const { user } = await setup([ex("A", { plannedSets: planned(1) }), ex("B", { plannedSets: planned(2) })]);
    await within(slot()).findByRole("form");
    scroll.mockClear();
    await user.click(logButton("A"));
    await waitFor(() => expect(logButton("B")).toBeInTheDocument());
    await quiet();
    const heading = within(card("B")).getByRole("heading", { level: 2 });
    expect(scrolled()).toContain(heading);
    expect(scrolled().some((el) => el instanceof Element && slot().contains(el))).toBe(false);
  });

  it("17.9 AC17: rest between sets doesn't scroll either", async () => {
    const { user, fake } = await setup([ex("A", { restSeconds: 90, plannedSets: planned(3) })]);
    await within(slot()).findByRole("form");
    scroll.mockClear();
    await user.click(logButton("A"));
    await waitFor(() => expect(setPosts(fake)).toHaveLength(1));
    await restBetweenSets();
    await quiet();
    expect(scroll).not.toHaveBeenCalled();
  });
});

describe("17.9 AC14 — timed sections", () => {
  const SET5: SectionTimer = { format: "set_timer", roundSeconds: 300, rounds: 5 };
  const FOUR: RoundTime[] = [221, 218, 210, 234].map((seconds, i) => ({ round: i + 1, seconds }));

  async function timed(user?: UserEvent) {
    const app = await startLiveSession(auth, {
      detail: {
        sections: [{ name: "Main", timer: SET5, roundTimes: FOUR }],
        exercises: [{ modality: "weight_reps", name: "Main lift", sectionIndex: 0, sets: [makeSet({ setNumber: 1 })] }],
      },
    });
    await within(slot()).findByRole("form");
    return { ...app, user: user ?? app.user };
  }

  it("17.9 AC14: Log result opens from the docked screen and gives focus back to its opener", async () => {
    const { user } = await timed();
    await user.click(screen.getByRole("button", { name: "Log result for Main" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Log result" }));
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Log result for Main" })).toHaveFocus());
  });

  it("17.9 AC14: an unsaved timer entry is said in the dock's status line", async () => {
    const { user } = await timed();
    online.set(false);
    window.dispatchEvent(new Event("offline"));
    await user.click(screen.getByRole("button", { name: "Log result for Main" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Log result" }));
    await user.type(dialog.getByLabelText("Round 5"), "330");
    await user.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(within(slot()).getByTestId("session-status")).toHaveTextContent("1 timer entry not saved yet"));
    online.set(true);
    window.dispatchEvent(new Event("online"));
    await quiet();
  });
});

describe("17.9 AC18 — the bar keeps ActionBar's rules", () => {
  const read = (path: string): string => readSource(import.meta.url, path);
  const dockCss = read("./Dock.module.css");
  const actionBarCss = read("../../ui/ActionBar.module.css");

  it("17.9 AC18: the docked bar is still an ActionBar (its .bar class, so .bar > button { flex: 1 } holds), and the panel is not inside it", async () => {
    await setup([ex("A", { plannedSets: planned(3) })]);
    const panel = await within(slot()).findByRole("form");
    expect(bar()).toHaveClass(actionBarStyles.bar!);
    expect(bar().contains(panel)).toBe(false);
    expect(logButton("A").parentElement).toBe(bar());
    expect(cssRuleBody(actionBarCss, ".bar > button")).toMatch(/flex:\s*1\b/);
    expect(cssRuleBody(actionBarCss, ".hint")).toMatch(/flex-basis:\s*100%/);
  });

  it("17.9 AC18: in the dock the bar drops only its sticky place, its bleed, its own ground and its top line; its bottom padding (the home indicator at 64rem) stays ActionBar's", () => {
    const rule = cssRuleBody(dockCss, ".dock [data-session-bar]");
    expect(rule).toMatch(/position:\s*static/);
    expect(rule).toMatch(/margin:\s*0/);
    expect(rule).toMatch(/border-top:\s*0/);
    expect(rule).not.toMatch(/padding(-bottom)?\s*:/);
    // Its own layout (its buttons' flex, the hint's basis) stays ActionBar's; `flex: none` is only its place in the dock's
    // column, which pins it (AC6, owner option 1).
    expect(rule).not.toMatch(/display\s*:|flex-(direction|wrap|flow|basis|grow)\s*:|align-|justify-/);
    expect(rule).toMatch(/flex:\s*none/);
  });

  it("17.9 AC18: no other screen's bar changes: ActionBar's stylesheet names no dock, and only the dock restyles the session bar", () => {
    expect(actionBarCss).not.toMatch(/dock/i);
    expect(cssRuleBody(actionBarCss, ".bar")).toMatch(/position:\s*sticky/);
  });
});
