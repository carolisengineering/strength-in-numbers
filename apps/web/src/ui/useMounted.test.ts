import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useMounted } from "./useMounted";

/** Refactor PR 3b — false on the first render (a live region mounts empty), true once the first effect has run. */
describe("useMounted", () => {
  it("is false during the first render and true after it", () => {
    const seen: boolean[] = [];
    const { result } = renderHook(() => {
      const mounted = useMounted();
      seen.push(mounted);
      return mounted;
    });
    expect(seen[0]).toBe(false);
    expect(result.current).toBe(true);
  });
});
