import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSheetSession } from "./useSheetSession";

/** Refactor PR 3b — one open state for a sheet that mounts on its first open and starts fresh on each opening. */
describe("useSheetSession", () => {
  it("has no target before the first show, so the sheet never mounts until then", () => {
    const { result } = renderHook(() => useSheetSession<string>());
    expect(result.current.target).toBeNull();
    expect(result.current.open).toBe(false);
  });

  it("each show opens a new session for its target; hide keeps the target and session while the sheet closes", () => {
    const { result } = renderHook(() => useSheetSession<string>());
    act(() => result.current.show("a"));
    expect(result.current).toMatchObject({ target: "a", sessionKey: 1, open: true });

    act(() => result.current.hide());
    expect(result.current).toMatchObject({ target: "a", sessionKey: 1, open: false });

    act(() => result.current.show("a"));
    expect(result.current).toMatchObject({ target: "a", sessionKey: 2, open: true });

    act(() => result.current.show("b"));
    expect(result.current).toMatchObject({ target: "b", sessionKey: 3, open: true });
  });

  it("hide before any show changes nothing", () => {
    const { result } = renderHook(() => useSheetSession());
    act(() => result.current.hide());
    expect(result.current.target).toBeNull();
    expect(result.current.open).toBe(false);
  });

  it("a targetless sheet shows with true", () => {
    const { result } = renderHook(() => useSheetSession());
    act(() => result.current.show(true));
    expect(result.current).toMatchObject({ target: true, sessionKey: 1, open: true });
  });
});
