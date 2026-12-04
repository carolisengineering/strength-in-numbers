import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { LiveCardContext, NO_LIVE_CARD, useLiveCard, type LiveCard } from "./liveCard";

// Refactor PR 12d: the live screen gives every card its screen-wide values once, through `LiveCardContext`. With no
// provider (the edit screen) a card reads what the edit screen passed it before: no flags and a gone path that does
// nothing, every other value absent so the card's own defaults apply.

describe("useLiveCard — the card's screen-wide values", () => {
  it("with no provider returns NO_LIVE_CARD, the same object every render", () => {
    const { result, rerender } = renderHook(() => useLiveCard());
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
