import { screen, within } from "@testing-library/react";
import { Outlet } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Review focus 1: a shell that provides no dock slot (a screen rendered outside `AppShell`), so the screen has nowhere
// to dock even on a tall screen.
vi.mock("../../app/AppShell", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../app/AppShell")>();
  return {
    ...actual,
    AppShell: () => (
      <main>
        <Outlet />
      </main>
    ),
  };
});

import { auth } from "../../test/authStub";
import { setDockForm } from "../../test/desktop";
import { card, logButton } from "../../test/sessionHelpers";
import { cleanupApp, startLiveSession } from "../../test/workoutHarness";

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  setDockForm("full");
});
afterEach(() => cleanupApp());

describe("17.9 AC10 — no slot, no dock", () => {
  it("17.9 AC10: on a full-height screen with no slot, the card draws its panel and the bar stays in the screen", async () => {
    await startLiveSession(auth, { exercises: [{ modality: "weight_reps", name: "A" }] });
    expect(within(card("A")).getByRole("form")).toBeInTheDocument();
    expect(screen.getByRole("main").contains(screen.getByTestId("session-bar"))).toBe(true);
    expect(logButton("A")).toBeInTheDocument();
  });
});
