import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { desktopListenerCount, resetDesktop, setDesktop } from "../test/desktop";
import { useIsDesktop } from "./breakpoints";

afterEach(() => resetDesktop());

describe("17.12 AC2 — useIsDesktop reads the desktop query", () => {
  it("is false where there is no matchMedia (jsdom), so every other test runs the phone layout", () => {
    expect(typeof window.matchMedia).not.toBe("function");
    const { result } = renderHook(() => useIsDesktop());
    expect(result.current).toBe(false);
  });

  it("is right on the first render, with no effect-then-update (no flash of the other layout)", () => {
    setDesktop(true);
    const seen: boolean[] = [];
    renderHook(() => {
      const wide = useIsDesktop();
      seen.push(wide);
      return wide;
    });
    expect(seen).toEqual([true]);
  });

  it("re-renders when the window crosses the breakpoint", () => {
    setDesktop(true);
    const { result } = renderHook(() => useIsDesktop());
    expect(result.current).toBe(true);
    act(() => setDesktop(false));
    expect(result.current).toBe(false);
    act(() => setDesktop(true));
    expect(result.current).toBe(true);
  });

  it("removes its listener on unmount", () => {
    setDesktop(false);
    const { unmount } = renderHook(() => useIsDesktop());
    expect(desktopListenerCount()).toBe(1);
    unmount();
    expect(desktopListenerCount()).toBe(0);
  });

  it("minor 651: five re-renders ask matchMedia once", () => {
    setDesktop(true);
    // A new function, so a list kept from an earlier test isn't reused.
    const fake = window.matchMedia;
    let calls = 0;
    window.matchMedia = (q: string) => {
      calls += 1;
      return fake(q);
    };
    const { rerender, result } = renderHook(() => useIsDesktop());
    for (let i = 0; i < 5; i += 1) rerender();
    expect(result.current).toBe(true);
    expect(calls).toBe(1);
  });

  it("Review Focus 1: a matchMedia removed and installed again is read afresh", () => {
    setDesktop(true);
    const first = renderHook(() => useIsDesktop());
    expect(first.result.current).toBe(true);
    first.unmount();
    resetDesktop();
    const second = renderHook(() => useIsDesktop());
    expect(second.result.current).toBe(false);
    second.unmount();
    setDesktop(true);
    const third = renderHook(() => useIsDesktop());
    expect(third.result.current).toBe(true);
    act(() => setDesktop(false));
    expect(third.result.current).toBe(false);
  });
});
