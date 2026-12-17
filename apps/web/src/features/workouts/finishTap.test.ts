import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { beginFinishTap, useFinishTap } from "./finishTap";

describe("minor 639 — a tap ends only itself", () => {
  const begin = (workoutId: string) => {
    let end!: () => void;
    act(() => {
      end = beginFinishTap(workoutId);
    });
    return () => act(() => end());
  };

  it("an earlier tap's end leaves a later tap on another workout in place", () => {
    const { result } = renderHook(() => useFinishTap());
    const endA = begin("a");
    const endB = begin("b");
    endA();
    expect(result.current).toBe("b");
    endB();
    expect(result.current).toBeNull();
  });

  it("the same workout tapped twice: the first tap's end leaves the second in place", () => {
    const { result } = renderHook(() => useFinishTap());
    const endFirst = begin("a");
    const endSecond = begin("a");
    endFirst();
    expect(result.current).toBe("a");
    endSecond();
    expect(result.current).toBeNull();
  });

  it("ending a tap twice is harmless", () => {
    const { result } = renderHook(() => useFinishTap());
    const endA = begin("a");
    expect(result.current).toBe("a");
    endA();
    endA();
    expect(result.current).toBeNull();
  });
});
