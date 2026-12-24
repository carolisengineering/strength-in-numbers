import type { PlannedSet } from "@sin/core";
import { within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Spec 17.14 AC7's rule, forced: jsdom has no layout, so the measured placement would always be "head". Here every
// measurement says the name and the slot can't share the head's line, as at 200% text.
vi.mock("./restSlotPlacement", () => ({ restSlotPlacement: () => "measure" }));

import { auth } from "../../test/authStub";
import { setDockForm } from "../../test/desktop";
import { card } from "../../test/sessionHelpers";
import { cleanupApp, startLiveSession } from "../../test/workoutHarness";

/** A ResizeObserver that never fires, so `useRestSlotPlacement` measures once on mount (it needs one to measure). */
class StillObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("ResizeObserver", StillObserver);
});
afterEach(() => {
  cleanupApp();
  vi.unstubAllGlobals();
});

const planned = (n: number): PlannedSet[] => Array.from({ length: n }, () => ({ setType: "working", repsLow: 5, repsHigh: 5, weight: 100, weightUnit: "kg" }));
const bench = { modality: "weight_reps", name: "Bench", plannedSets: planned(3) } as const;

describe("17.9 AC16 — the rest slot stays in the head", () => {
  it("17.9 AC16: inline, a head too narrow for both moves the slot to the first measure's label line (17.14 AC7)", async () => {
    setDockForm("inline");
    await startLiveSession(auth, { exercises: [bench] });
    const panel = within(card("Bench")).getByRole("form");
    expect(panel.querySelector("[data-panel-head] [data-rest-slot]")).toBeNull();
    expect(panel.querySelectorAll("[data-rest-slot]")).toHaveLength(1);
  });

  it("17.9 AC16: docked, the same head keeps the slot on the label row, so a rest never changes the label's height", async () => {
    setDockForm("full");
    await startLiveSession(auth, { exercises: [bench] });
    const slot = document.querySelector<HTMLElement>("[data-dock-slot]")!;
    const panel = await within(slot).findByRole("form");
    expect(panel.querySelector("[data-panel-head] [data-rest-slot]")).not.toBeNull();
    expect(panel.querySelectorAll("[data-rest-slot]")).toHaveLength(1);
  });
});
