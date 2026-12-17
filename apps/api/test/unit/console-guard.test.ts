import { describe, expect, it, vi } from "vitest";

import { createConsoleGuard, expectConsoleError } from "../helpers/console-guard.js";

/** A guard over a console of its own, so nothing here reaches the suite's. */
function setup(allow: { prefix: string; reason: string }[] = []) {
  const printed = vi.fn();
  const fake = { error: printed as (...args: unknown[]) => void };
  return { guard: createConsoleGuard(fake, allow), fake, printed };
}

describe("createConsoleGuard (refactor 2 PR 8c)", () => {
  it("an error nobody expected fails the test with its text, and is still printed", () => {
    const { guard, fake, printed } = setup();
    guard.start();
    fake.error("it broke", { at: 1 });
    expect(() => guard.end()).toThrow(/unexpected console\.error[^]*it broke \{ at: 1 \}/);
    expect(printed).toHaveBeenCalledWith("it broke", { at: 1 });
  });

  it("a quiet test passes, and one test's error isn't charged to the next", () => {
    const { guard, fake } = setup();
    guard.start();
    fake.error("first");
    expect(() => guard.end()).toThrow("first");
    guard.start();
    expect(() => guard.end()).not.toThrow();
    expect(() => guard.finish()).not.toThrow();
  });

  it("an allowed prefix passes; the same words later in the line don't", () => {
    const { guard, fake } = setup([{ prefix: "Not implemented: navigation", reason: "jsdom" }]);
    guard.start();
    fake.error("Not implemented: navigation to another Document");
    expect(() => guard.end()).not.toThrow();
    guard.start();
    fake.error("Oops. Not implemented: navigation");
    expect(() => guard.end()).toThrow("Oops.");
  });

  it("an expected error passes unprinted, once, by substring or pattern", () => {
    const { guard, fake, printed } = setup();
    guard.start();
    guard.expectError("is gone");
    guard.expectError(/^late: \d+$/);
    fake.error("late: 12");
    fake.error("the row is gone");
    expect(() => guard.end()).not.toThrow();
    expect(printed).not.toHaveBeenCalled();
    guard.start();
    guard.expectError("is gone");
    fake.error("the row is gone");
    fake.error("the row is gone");
    expect(() => guard.end()).toThrow("the row is gone");
  });

  it("an expected error that never came fails the test", () => {
    const { guard } = setup();
    guard.start();
    guard.expectError("is gone");
    expect(() => guard.end()).toThrow(/expected console\.error never came[^]*is gone/);
  });

  it("Review focus 2: a different error than the expected one fails, naming both", () => {
    const { guard, fake } = setup();
    guard.start();
    guard.expectError("is gone");
    fake.error("it broke");
    const failure = (() => {
      try {
        guard.end();
      } catch (error) {
        return String(error);
      }
      return "";
    })();
    expect(failure).toContain("it broke");
    expect(failure).toContain("is gone");
  });

  it("Review focus 4: an Error, and React's format strings, are read as their formatted first line", () => {
    const { guard, fake } = setup([{ prefix: "TypeError: no such thing", reason: "a test" }, { prefix: "Save failed for set 3", reason: "a test" }]);
    guard.start();
    fake.error(new TypeError("no such thing"));
    fake.error("%s failed for set %d", "Save", 3, "\n    at somewhere");
    fake.error("\n\nSave failed for set 3\nand more");
    expect(() => guard.end()).not.toThrow();
  });

  it("Review focus 1: an error logged between tests is charged to neither, and fails the file at its end", () => {
    const { guard, fake } = setup();
    guard.start();
    guard.end();
    fake.error("too late");
    guard.start();
    expect(() => guard.end()).not.toThrow();
    expect(() => guard.finish()).toThrow(/outside a test[^]*too late/);
  });

  it("Review focus 3: a test's own spy on console.error still works, and the guard leaves it alone", () => {
    const { guard, fake } = setup();
    guard.start();
    const spy = vi.spyOn(fake, "error");
    fake.error("seen by the spy");
    expect(spy).toHaveBeenCalledWith("seen by the spy");
    spy.mockRestore();
    expect(() => guard.end()).not.toThrow();
    guard.start();
    fake.error("after the spy is gone");
    expect(() => guard.end()).toThrow("after the spy is gone");
  });

  it("expecting an error outside a test throws", () => {
    const { guard } = setup();
    expect(() => guard.expectError("x")).toThrow("inside a test");
  });
});

describe("installConsoleGuard", () => {
  it("is installed for this package's tests", () => {
    expectConsoleError("only a check");
    console.error("only a check that the setup file installed the guard");
  });
});
