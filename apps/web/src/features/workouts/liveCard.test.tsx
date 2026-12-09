import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { LiveCardContext, NO_LIVE_CARD, useLiveCard, type LiveCard } from "./liveCard";
import { ScreenModeContext } from "./screenMode";

// Refactor PR 12d: the live screen gives every card its screen-wide values once, through `LiveCardContext`. On the edit
// screen there is no provider, and a card gets `NO_LIVE_CARD`: no flags, a gone path that does nothing, every other
// value absent so the card's own defaults apply. In live mode a card with no provider throws (minor 981). The drawn
// cards with no provider are the edit screen's suites (`edit/EditWorkoutScreen.*.test.tsx`), which render every card
// kind; a standalone live card would need the live screen's props built by hand, so none is rendered here.

const editMode = ({ children }: { children: ReactNode }) => (
  <ScreenModeContext.Provider value={{ kind: "edit", workoutId: "w", report: vi.fn() }}>{children}</ScreenModeContext.Provider>
);

describe("useLiveCard — the card's screen-wide values", () => {
  it("in edit mode with no provider returns NO_LIVE_CARD, the same object every render", () => {
    const { result, rerender } = renderHook(() => useLiveCard(), { wrapper: editMode });
    const first = result.current;
    rerender();

    expect(first).toBe(NO_LIVE_CARD);
    expect(result.current).toBe(first);
  });

  it("NO_LIVE_CARD is the edit screen's card: no flags, a gone path that does nothing, nothing else", () => {
    expect(NO_LIVE_CARD.flaggedIds.size).toBe(0);
    expect(NO_LIVE_CARD.onGone("gone")).toBeUndefined();
    expect(Object.keys(NO_LIVE_CARD).sort()).toEqual(["flaggedIds", "onGone"]);
    expect(Object.isFrozen(NO_LIVE_CARD)).toBe(true);
  });

  it("with a provider returns the provided value", () => {
    const value: LiveCard = {
      sync: new Map(),
      flaggedIds: new Set(["s1"]),
      firstFlaggedId: "s1",
      firstFlaggedRef: vi.fn(),
      firstFailedId: null,
      failedRowRef: vi.fn(),
      onDiscardOp: vi.fn(),
      onGone: vi.fn(),
      onOverlayChange: vi.fn(),
    };
    const wrapper = ({ children }: { children: ReactNode }) => <LiveCardContext.Provider value={value}>{children}</LiveCardContext.Provider>;

    const { result } = renderHook(() => useLiveCard(), { wrapper });

    expect(result.current).toBe(value);
  });
});

describe("minor 981 — a live card needs its provider", () => {
  it("minor 981: in live mode with no provider it throws", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => renderHook(() => useLiveCard())).toThrow("A live card needs LiveCardContext");
    spy.mockRestore();
  });
});
