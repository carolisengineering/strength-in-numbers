import { describe, expect, it } from "vitest";
import { errorClass, groupBy, isoDate } from "../../src/util.js";

/** Refactor PR 1 — the three small helpers the API wrote in place, now in one module. */
describe("errorClass — the error_class log field", () => {
  it("equals `(err as Error)?.constructor?.name ?? typeof err` on odd values", () => {
    expect(errorClass(null)).toBe("object");
    expect(errorClass(undefined)).toBe("undefined");
    expect(errorClass("x")).toBe("String");
    expect(errorClass(Object.create(null))).toBe("object");
    expect(errorClass(new TypeError("boom"))).toBe("TypeError");
  });
});

describe("isoDate — a Date's UTC calendar day", () => {
  it("is YYYY-MM-DD at both ends of the UTC day", () => {
    expect(isoDate(new Date("2026-10-05T00:00:00.000Z"))).toBe("2026-10-05");
    expect(isoDate(new Date("2026-10-05T23:59:59.999Z"))).toBe("2026-10-05");
  });
});

describe("groupBy — rows by key", () => {
  it("keeps first-seen key order and row order within a key", () => {
    const rows = [{ k: "b", n: 1 }, { k: "a", n: 2 }, { k: "b", n: 3 }];
    const grouped = groupBy(rows, (r) => r.k);
    expect([...grouped.keys()]).toEqual(["b", "a"]);
    expect(grouped.get("b")).toEqual([{ k: "b", n: 1 }, { k: "b", n: 3 }]);
    expect(grouped.get("a")).toEqual([{ k: "a", n: 2 }]);
  });

  it("gives an empty map for no rows", () => {
    expect(groupBy([] as { k: string }[], (r) => r.k).size).toBe(0);
  });
});
