import { describe, expect, it } from "vitest";
import { messageOf } from "../src/node/message-of.ts";

describe("refactor 2 PR 4b — messageOf", () => {
  it("is an Error's message", () => {
    expect(messageOf(new Error("x"))).toBe("x");
  });

  it("is anything else as a string", () => {
    expect(messageOf("y")).toBe("y");
    expect(messageOf(undefined)).toBe("undefined");
  });
});
