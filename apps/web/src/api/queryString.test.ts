import { describe, expect, it } from "vitest";

import { queryString } from "./queryString";

describe("refactor PR 5 — queryString", () => {
  it("is empty when nothing is set", () => {
    expect(queryString({})).toBe("");
    expect(queryString({ from: undefined, workoutId: null })).toBe("");
  });

  it("keeps the parameters in insertion order and skips unset ones", () => {
    expect(queryString({ workoutId: "w1", skipped: undefined, exerciseId: "e1" })).toBe("?workoutId=w1&exerciseId=e1");
    expect(queryString({ exerciseId: "e1", workoutId: "w1" })).toBe("?exerciseId=e1&workoutId=w1");
  });

  it("encodes values as the clients' URLSearchParams did", () => {
    const value = "a b&c=d/é";
    const expected = new URLSearchParams();
    expected.set("from", value);
    expect(queryString({ from: value })).toBe(`?${expected.toString()}`);
    expect(queryString({ from: value })).toBe("?from=a+b%26c%3Dd%2F%C3%A9");
  });

  it("writes a number as its decimal text", () => {
    expect(queryString({ limit: 20 })).toBe("?limit=20");
  });
});
