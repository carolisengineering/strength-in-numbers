import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Minor 1299: while `armed`, the import's Back-unwind after Save (`leaveTo`'s `navigate(-depth)`) throws once, so the
// editor's `onSaved` throws and the 1155 fallback replaces the editor's entry with the routine's page.
const nav = vi.hoisted(() => ({ armed: false }));
vi.mock("react-router", async (original) => {
  const real = await original<typeof import("react-router")>();
  return {
    ...real,
    useNavigate: () => {
      const navigate = real.useNavigate();
      return ((to: unknown, options?: unknown) => {
        if (nav.armed && typeof to === "number" && to < 0) {
          nav.armed = false;
          throw new Error("navigation failed");
        }
        return navigate(to as never, options as never);
      }) as ReturnType<typeof real.useNavigate>;
    },
  };
});

import { importCatalog } from "../../../test/importFixtures";
import { quiet } from "../../../test/quiet";
import { addFromPicker } from "../../../test/routineHarness";
import { createWorkoutFake } from "../../../test/workoutFake";
import { cleanupApp, prepareApp, renderApp } from "../../../test/workoutHarness";
import { IMPORT_PATH, WORKOUTS_PATH } from "../paths";
import { OPEN_ANYWAY, PASTE_TITLE, READ_BUTTON, TEXT_LABEL } from "./messages";
import { auth } from "../../../test/authStub";

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  nav.armed = false;
});
afterEach(() => cleanupApp());

const ROUTINE_PAGE = /^\/app\/workouts\/routines\/[0-9a-f-]{36}$/;

describe("minor 1299 — the fallback after a failed import unwind leaves no redirect behind", () => {
  it("minor 1299: the routine's page opens, and the next Back lands in the import instead of bouncing back to it", async () => {
    const fake = createWorkoutFake({ catalog: [...importCatalog], serveExercises: true });
    prepareApp({ auth, fake, catalog: [...importCatalog] });
    const { user, router } = renderApp(WORKOUTS_PATH);
    await act(() => router.navigate(IMPORT_PATH));
    await screen.findByRole("heading", { level: 1, name: PASTE_TITLE });
    // No exercises in the text: Open anyway goes straight to the editor, so the paste screen is the entry behind it.
    await user.click(await screen.findByLabelText(TEXT_LABEL));
    await user.paste("Home\nWarmup\nWalk it off.");
    await user.click(screen.getByRole("button", { name: READ_BUTTON }));
    await user.click(await screen.findByRole("button", { name: OPEN_ANYWAY }));
    await screen.findByRole("heading", { level: 1, name: "New routine" });
    await user.type(screen.getByLabelText("Name"), "Home");
    await addFromPicker(user, /^Barbell bench press/);
    nav.armed = true;
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(ROUTINE_PAGE));
    expect(nav.armed).toBe(false); // the unwind did throw
    expect(fake.state.routines.size).toBe(1);
    await act(() => router.navigate(-1));
    // The import's session went with its layout, so its pending redirect did too: one Back lands in the import (the
    // fallback's known history limit, documented on it), and nothing sends the lifter back to the routine's page.
    await screen.findByRole("heading", { level: 1, name: PASTE_TITLE });
    await quiet();
    expect(router.state.location.pathname).toBe(IMPORT_PATH);
  });
});
