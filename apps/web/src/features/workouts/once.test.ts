import { describe, expect, it, vi } from "vitest";

import { once } from "./once";

describe("refactor 2 PR 7 — once", () => {
  it("calls fn with the first call's arguments and ignores every later call", () => {
    const fn = vi.fn((_error: unknown, _op: string, _reason?: string) => undefined);
    const first = new Error("first");
    const reportOnce = once(fn);
    reportOnce(first, "write", "json");
    reportOnce(new Error("second"), "read");
    reportOnce(new Error("third"), "remove", "refused");
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith(first, "write", "json");
  });

  it("is spent even when fn throws, so a throwing reporter is not called again", () => {
    const fn = vi.fn(() => {
      throw new Error("reporter failed");
    });
    const reportOnce = once(fn);
    expect(() => reportOnce()).toThrow("reporter failed");
    reportOnce();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("each call of once makes its own latch", () => {
    const fn = vi.fn();
    once(fn)("a");
    once(fn)("b");
    expect(fn.mock.calls).toEqual([["a"], ["b"]]);
  });
});
