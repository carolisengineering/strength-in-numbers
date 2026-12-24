import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { dockListenerCount, resetDesktop, resetDockForm, setDesktop, setDockForm, setDockHeight } from "../test/desktop";
import { useIsDesktop } from "./breakpoints";
import { DOCK_COMPACT_QUERY, DOCK_FULL_QUERY, useDockMode } from "./dockMode";

afterEach(() => {
  document.documentElement.style.removeProperty("font-size");
  resetDockForm();
});

describe("17.9 AC8 — the mode", () => {
  it("17.9 AC8: the two thresholds are the spec's heights", () => {
    expect(DOCK_FULL_QUERY).toBe("(min-height: 41.5rem)");
    expect(DOCK_COMPACT_QUERY).toBe("(min-height: 36rem)");
  });

  it("17.9 AC8: with no matchMedia (jsdom) the mode is inline, today's layout", () => {
    const { result } = renderHook(() => useDockMode());
    expect(result.current).toBe("inline");
  });

  it.each(["full", "compact", "inline"] as const)("17.9 AC8: a %s-height screen gives that mode", (form) => {
    setDockForm(form);
    const { result } = renderHook(() => useDockMode());
    expect(result.current).toBe(form);
  });

  it("17.9 AC8: a mounted hook follows a change (a rotation, a resized window)", () => {
    setDockForm("full");
    const { result } = renderHook(() => useDockMode());
    act(() => setDockForm("compact"));
    expect(result.current).toBe("compact");
    act(() => setDockForm("inline"));
    expect(result.current).toBe("inline");
  });

  it("17.9 AC8: a hook that unmounts leaves no listener", () => {
    setDockForm("full");
    const { unmount } = renderHook(() => useDockMode());
    expect(dockListenerCount()).toBeGreaterThan(0);
    unmount();
    expect(dockListenerCount()).toBe(0);
  });

  it("17.9 AC8: a dock form and a desktop width compose (one fake answers both)", () => {
    setDesktop(true);
    setDockForm("compact");
    const { result } = renderHook(() => ({ dock: useDockMode(), wide: useIsDesktop() }));
    expect(result.current).toEqual({ dock: "compact", wide: true });
    resetDesktop();
  });
});

// Review (code review): `rem` in a media query is the browser's first font size, never the root size `textSize` writes,
// so the literal queries alone would keep docking at 200% text. The spec (§5.1, amended 2026-12-24) says Large Text falls
// back sooner; the hook scales the heights by the root's percent.
describe("17.9 AC8 — Large Text falls back sooner", () => {
  it("17.9 AC8: at 150% text a 50rem screen (full at 100%) is inline: full needs 62.25rem, compact 54rem", () => {
    setDockHeight(50);
    document.documentElement.style.fontSize = "150%";
    const { result } = renderHook(() => useDockMode());
    expect(result.current).toBe("inline");
  });

  it("17.9 AC8: at 120% text a 45rem screen is compact (full needs 49.8rem, compact 43.2rem)", () => {
    setDockHeight(45);
    document.documentElement.style.fontSize = "120%";
    const { result } = renderHook(() => useDockMode());
    expect(result.current).toBe("compact");
  });

  it("17.9 AC8: at 200% text nothing docks on a phone-sized screen (52.75rem, 844 px)", () => {
    setDockHeight(52.75);
    document.documentElement.style.fontSize = "200%";
    const { result } = renderHook(() => useDockMode());
    expect(result.current).toBe("inline");
  });

  it("17.9 AC8: at 100% text the same screen still gets the spec's literal queries: full", () => {
    setDockHeight(52.75);
    const { result } = renderHook(() => useDockMode());
    expect(result.current).toBe("full");
  });

  it("17.9 AC8: a text size change while the screen is open re-reads the mode, and leaves no listener after unmount", async () => {
    setDockHeight(52.75);
    const { result, unmount } = renderHook(() => useDockMode());
    expect(result.current).toBe("full");
    act(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await waitFor(() => expect(result.current).toBe("inline"));
    act(() => {
      document.documentElement.style.removeProperty("font-size");
    });
    await waitFor(() => expect(result.current).toBe("full"));
    unmount();
    expect(dockListenerCount()).toBe(0);
  });
});
