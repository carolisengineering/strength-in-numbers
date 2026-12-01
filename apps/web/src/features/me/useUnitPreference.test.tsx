import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useMe } from "./useMe";
import { useUnitPreference } from "./useUnitPreference";

vi.mock("./useMe", () => ({ useMe: vi.fn() }));

/** Refactor PR 3b — one read of the lifter's unit, "kg" until `me` has loaded (as every `?? "kg"` did). */
describe("useUnitPreference", () => {
  beforeEach(() => vi.mocked(useMe).mockReset());

  it('is "kg" before me loads', () => {
    vi.mocked(useMe).mockReturnValue({ data: undefined } as ReturnType<typeof useMe>);
    expect(renderHook(() => useUnitPreference()).result.current).toBe("kg");
  });

  it("is the stored preference once me has loaded", () => {
    vi.mocked(useMe).mockReturnValue({ data: { unitPreference: "lb" } } as ReturnType<typeof useMe>);
    expect(renderHook(() => useUnitPreference()).result.current).toBe("lb");
  });
});
