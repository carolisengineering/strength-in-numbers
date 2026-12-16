import { afterEach, describe, expect, it, vi } from "vitest";
import { makeChecker } from "../../../web/scripts/lib/checker.mjs";

afterEach(() => vi.restoreAllMocks());

describe("refactor 2 PR 7 — makeChecker (the web scripts' check-and-fail lines)", () => {
  it("a passing check writes `<prefix>: ok — <message>` to stdout and leaves failed false", () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const checker = makeChecker("assert-x");
    checker.check(true, "it holds");
    expect(out.mock.calls).toEqual([["assert-x: ok — it holds\n"]]);
    expect(err).not.toHaveBeenCalled();
    expect(checker.failed).toBe(false);
  });

  it("a failing check writes `<prefix>: FAIL — <message>` to stderr, and failed stays true after a later pass", () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const checker = makeChecker("web-smoke");
    checker.check(false, "it broke");
    expect(err.mock.calls).toEqual([["web-smoke: FAIL — it broke\n"]]);
    expect(checker.failed).toBe(true);
    checker.check(true, "this one holds");
    expect(out.mock.calls).toEqual([["web-smoke: ok — this one holds\n"]]);
    expect(checker.failed).toBe(true);
  });

  it("check can be passed on unbound, as each script calls it `assert`", () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const checker = makeChecker("assert-x");
    const assert = checker.check;
    assert(false, "unbound");
    expect(checker.failed).toBe(true);
  });

  it("each checker keeps its own failed flag", () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const first = makeChecker("a");
    const second = makeChecker("b");
    first.check(false, "x");
    expect(first.failed).toBe(true);
    expect(second.failed).toBe(false);
  });
});
