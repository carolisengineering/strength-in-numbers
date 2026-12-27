import { act, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { createMemoryRouter, MemoryRouter, Outlet, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The test setup mocks the hook for every file (Spec 13.2 AC27); this file checks the real one and its store.
vi.unmock("./useScreenShown");

import { PaneContext, type PaneValue } from "../ui/paneContext";
import { observability } from "../test/observabilityStub";
import { ScreenClock } from "./ScreenClock";
import { discardPendingScreen, markReady, noteLocation, resetScreenClockForTests, SCREEN_SHOWN_MAX_MS } from "./screenShown";
import { useScreenShown } from "./useScreenShown";

const FRAME_MS = 16;
const shown = () => observability.track.mock.calls.filter(([name]) => name === "screen_shown");

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, "visibilityState", { value: hidden ? "hidden" : "visible", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance", "Date"] });
  resetScreenClockForTests();
});
afterEach(() => {
  vi.useRealTimers();
  delete (document as { visibilityState?: unknown }).visibilityState;
});

describe("13.2 AC24 — screen-shown timing", () => {
  it("the first location, the page load, records nothing", () => {
    noteLocation("k1", "/app/history", "POP");
    markReady("k1", "history");
    vi.advanceTimersByTime(FRAME_MS);
    expect(shown()).toEqual([]);
  });

  it("a move to a new key, ready 400 ms later, records once, in the next frame", () => {
    noteLocation("k1", "/app/workouts", "POP");
    noteLocation("k2", "/app/history", "PUSH");
    vi.advanceTimersByTime(400 - FRAME_MS);
    markReady("k2", "history");
    expect(shown()).toEqual([]);
    vi.advanceTimersByTime(FRAME_MS);
    expect(shown()).toEqual([["screen_shown", { screen: "history", form: "phone", ms: 400 }]]);
    markReady("k2", "history");
    vi.advanceTimersByTime(FRAME_MS);
    expect(shown()).toHaveLength(1);
  });

  it("a location seen before is not timed again", () => {
    noteLocation("k1", "/app/workouts", "POP");
    noteLocation("k2", "/app/history", "PUSH");
    markReady("k2", "history");
    vi.advanceTimersByTime(FRAME_MS);
    noteLocation("k2", "/app/history", "PUSH");
    markReady("k2", "history");
    vi.advanceTimersByTime(FRAME_MS);
    expect(shown()).toHaveLength(1);
  });

  it("a move to a third key before ready records nothing for the second", () => {
    noteLocation("k1", "/app/workouts", "POP");
    noteLocation("k2", "/app/history", "PUSH");
    vi.advanceTimersByTime(100);
    noteLocation("k3", "/app/exercises", "PUSH");
    markReady("k2", "history");
    vi.advanceTimersByTime(FRAME_MS);
    expect(shown()).toEqual([]);
  });

  it("going hidden while waiting records nothing", () => {
    noteLocation("k1", "/app/workouts", "POP");
    noteLocation("k2", "/app/history", "PUSH");
    setHidden(true);
    setHidden(false);
    markReady("k2", "history");
    vi.advanceTimersByTime(FRAME_MS);
    expect(shown()).toEqual([]);
  });

  it("a wait over 60 s records nothing; one just under it does", () => {
    noteLocation("k1", "/app/workouts", "POP");
    noteLocation("k2", "/app/history", "PUSH");
    vi.advanceTimersByTime(SCREEN_SHOWN_MAX_MS + 1);
    markReady("k2", "history");
    vi.advanceTimersByTime(FRAME_MS);
    expect(shown()).toEqual([]);
    noteLocation("k3", "/app/exercises", "PUSH");
    vi.advanceTimersByTime(SCREEN_SHOWN_MAX_MS - 2 * FRAME_MS);
    markReady("k3", "exercise");
    vi.advanceTimersByTime(FRAME_MS);
    expect(shown()).toHaveLength(1);
    const { ms } = shown()[0]![1] as { ms: number };
    expect(ms).toBeGreaterThan(SCREEN_SHOWN_MAX_MS - 2 * FRAME_MS);
    expect(ms).toBeLessThanOrEqual(SCREEN_SHOWN_MAX_MS);
  });

  it("Review focus 1: a replace to the same path keeps the push's start, and records once", () => {
    noteLocation("k1", "/app/history", "POP");
    noteLocation("k2", "/app/workouts", "PUSH");
    vi.advanceTimersByTime(50);
    noteLocation("k3", "/app/workouts", "REPLACE");
    vi.advanceTimersByTime(350 - FRAME_MS);
    markReady("k2", "workouts");
    markReady("k3", "workouts");
    vi.advanceTimersByTime(FRAME_MS);
    expect(shown()).toEqual([["screen_shown", { screen: "workouts", form: "phone", ms: 400 }]]);
  });

  it("code review 1: the page load's redirects (/app to /app/workouts) are still the page load", () => {
    noteLocation("k1", "/callback", "POP");
    noteLocation("k2", "/app", "REPLACE");
    noteLocation("k3", "/app/workouts", "REPLACE");
    markReady("k3", "workouts");
    vi.advanceTimersByTime(FRAME_MS);
    expect(shown()).toEqual([]);
    noteLocation("k4", "/app/history", "PUSH");
    markReady("k4", "history");
    vi.advanceTimersByTime(FRAME_MS);
    expect(shown()).toHaveLength(1);
  });

  it("code review 2: the replace that follows a start (a routine's Start) is not timed either", () => {
    noteLocation("k1", "/app/history", "POP");
    noteLocation("k2", "/app/workouts/routines/r1", "PUSH");
    discardPendingScreen();
    noteLocation("k3", "/app/workouts", "REPLACE");
    markReady("k3", "active-session");
    vi.advanceTimersByTime(FRAME_MS);
    expect(shown()).toEqual([]);
    // The next move is timed again.
    noteLocation("k4", "/app/workouts/w1", "PUSH");
    markReady("k4", "finished-workout");
    vi.advanceTimersByTime(FRAME_MS);
    expect(shown()).toHaveLength(1);
  });

  it("final review 1: a same-path replace after the move already recorded starts no second measure", () => {
    noteLocation("k1", "/app/history", "POP");
    noteLocation("k2", "/app/workouts", "PUSH");
    markReady("k2", "workouts");
    vi.advanceTimersByTime(FRAME_MS);
    noteLocation("k3", "/app/workouts", "REPLACE");
    markReady("k3", "workouts");
    vi.advanceTimersByTime(FRAME_MS);
    expect(shown()).toHaveLength(1);
  });

  it("final review 1: ready, then the replace before the frame, records once", () => {
    noteLocation("k1", "/app/history", "POP");
    noteLocation("k2", "/app/workouts", "PUSH");
    vi.advanceTimersByTime(100);
    markReady("k2", "workouts");
    noteLocation("k3", "/app/workouts", "REPLACE");
    markReady("k3", "workouts");
    vi.advanceTimersByTime(2 * FRAME_MS);
    expect(shown()).toHaveLength(1);
  });

  it("final review 2: Back and Forward to a key seen before discards the measure", () => {
    noteLocation("k1", "/app/history", "POP");
    noteLocation("k2", "/app/exercises/x", "PUSH");
    noteLocation("k1", "/app/history", "POP");
    noteLocation("k2", "/app/exercises/x", "POP");
    markReady("k2", "exercise");
    vi.advanceTimersByTime(FRAME_MS);
    expect(shown()).toEqual([]);
  });

  it("final review 2: a re-render on the same key keeps the measure", () => {
    noteLocation("k1", "/app/history", "POP");
    noteLocation("k2", "/app/exercises/x", "PUSH");
    noteLocation("k2", "/app/exercises/x", "PUSH");
    markReady("k2", "exercise");
    vi.advanceTimersByTime(FRAME_MS);
    expect(shown()).toHaveLength(1);
  });

  it("final review 3: discardPendingScreen ends the measure, so a screen ready later records nothing", () => {
    noteLocation("k1", "/app/history", "POP");
    noteLocation("k2", "/app/workouts", "PUSH");
    discardPendingScreen();
    markReady("k2", "active-session");
    vi.advanceTimersByTime(FRAME_MS);
    expect(shown()).toEqual([]);
  });

  it("a replace to another path starts a new measure", () => {
    noteLocation("k1", "/app/history", "POP");
    noteLocation("k2", "/app/progress", "PUSH");
    vi.advanceTimersByTime(50);
    noteLocation("k3", "/app/exercises/records", "REPLACE");
    vi.advanceTimersByTime(100);
    markReady("k3", "exercise");
    vi.advanceTimersByTime(FRAME_MS);
    expect(shown()).toHaveLength(1);
    const { screen, ms } = shown()[0]![1] as { screen: string; ms: number };
    expect(screen).toBe("exercise");
    // From the replace (100 ms and a frame), not the push before it (150 ms and a frame).
    expect(ms).toBeGreaterThanOrEqual(100);
    expect(ms).toBeLessThanOrEqual(100 + FRAME_MS);
  });
});

function Probe({ ready = true }: { ready?: boolean }) {
  useScreenShown("history", ready);
  return null;
}

function renderAt(children: ReactNode, pane?: PaneValue) {
  // A second location, so the page load is already behind.
  noteLocation("first", "/app/workouts", "POP");
  const tree = <MemoryRouter initialEntries={[{ pathname: "/app/history", key: "second" }]}>{children}</MemoryRouter>;
  noteLocation("second", "/app/history", "PUSH");
  return render(pane === undefined ? tree : <PaneContext.Provider value={pane}>{tree}</PaneContext.Provider>);
}

describe("13.2 AC24 — the hook", () => {
  it("cached data counts: ready on the first render records a small time", () => {
    renderAt(<Probe />);
    act(() => vi.advanceTimersByTime(FRAME_MS));
    expect(shown()).toHaveLength(1);
    expect((shown()[0]![1] as { ms: number }).ms).toBeLessThan(50);
  });

  it("not ready records nothing until ready", () => {
    const view = renderAt(<Probe ready={false} />);
    act(() => vi.advanceTimersByTime(200));
    expect(shown()).toEqual([]);
    view.rerender(
      <MemoryRouter initialEntries={[{ pathname: "/app/history", key: "second" }]}>
        <Probe ready />
      </MemoryRouter>,
    );
    act(() => vi.advanceTimersByTime(FRAME_MS));
    expect(shown()).toHaveLength(1);
  });

  it("Review focus 5: in the list pane it records nothing", () => {
    renderAt(<Probe />, { slot: "list", selectedId: null });
    act(() => vi.advanceTimersByTime(FRAME_MS));
    expect(shown()).toEqual([]);
  });

  it("Review focus 5: in the detail pane it records", () => {
    renderAt(<Probe />, { slot: "detail", selectedId: "w1" });
    act(() => vi.advanceTimersByTime(FRAME_MS));
    expect(shown()).toHaveLength(1);
  });

  it("the clock starts before the new screen renders: a 30 ms render is counted", async () => {
    function Slow() {
      vi.advanceTimersByTime(30);
      useScreenShown("history", true);
      return null;
    }
    const router = createMemoryRouter(
      [
        {
          element: (
            <>
              <ScreenClock />
              <Outlet />
            </>
          ),
          children: [
            { path: "/a", element: null },
            { path: "/b", element: <Slow /> },
          ],
        },
      ],
      { initialEntries: ["/a"] },
    );
    render(<RouterProvider router={router} />);
    await act(() => router.navigate("/b"));
    act(() => vi.advanceTimersByTime(FRAME_MS));
    expect(shown()).toHaveLength(1);
    expect((shown()[0]![1] as { ms: number }).ms).toBeGreaterThanOrEqual(30);
  });
});
