import { describe, expect, it } from "vitest";
import { exitCodeFor, UsageError } from "../src/node/usage-error.ts";

describe("refactor 2 PR 4a §2.4 — a usage or setup mistake exits 2, a run that failed exits 1", () => {
  it("a UsageError is 2", () => {
    expect(exitCodeFor(new UsageError("x"))).toBe(2);
  });

  it("any other error, or a thrown non-error, is 1", () => {
    expect(exitCodeFor(new Error("x"))).toBe(1);
    expect(exitCodeFor("x")).toBe(1);
    expect(exitCodeFor(undefined)).toBe(1);
  });

  it("a UsageError is an Error named UsageError, with its message unchanged", () => {
    const err = new UsageError("--target is required");
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("UsageError");
    expect(err.message).toBe("--target is required");
  });
});
