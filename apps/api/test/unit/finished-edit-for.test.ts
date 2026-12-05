import { describe, expect, it } from "vitest";
import { finishedEditFor, noRecompute } from "../../src/repositories/write-mode.js";

describe("Refactor 16b — finishedEditFor", () => {
  const id = "0190a000-0000-7000-8000-000000000001";

  it("a finished-mode write that can't affect records is noRecompute", () => {
    expect(finishedEditFor("finished", id)).toEqual(noRecompute(id));
  });

  it("a live write carries no finished edit", () => {
    expect(finishedEditFor("live", id)).toBeNull();
  });
});
