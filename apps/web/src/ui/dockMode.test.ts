import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { dockListenerCount, resetDesktop, resetDockForm, setDesktop, setDockForm } from "../test/desktop";
import { useIsDesktop } from "./breakpoints";
import { DOCK_COMPACT_QUERY, DOCK_FULL_QUERY, useDockMode } from "./dockMode";

afterEach(() => resetDockForm());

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
