import { describe, expect, it } from "vitest";

import { isLaterRead, markOf } from "./workoutsNotices";

const queryAt = (dataUpdateCount: number) => ({ state: { dataUpdateCount } });

describe("minor 1338 — a later read is known by its count and its query, never the clock", () => {
  it("the same query: only a higher count is later", () => {
    const q = queryAt(0);
    expect(isLaterRead({ query: q, count: 3 }, { query: q, count: 2 })).toBe(true);
    expect(isLaterRead({ query: q, count: 2 }, { query: q, count: 2 })).toBe(false);
    expect(isLaterRead({ query: q, count: 1 }, { query: q, count: 2 })).toBe(false);
  });

  it("a query made again (removed after a finish, then read) counts as later, whatever its count", () => {
    expect(isLaterRead({ query: queryAt(1), count: 1 }, { query: queryAt(5), count: 5 })).toBe(true);
  });

  it("a mark taken with no query yet: the first read that lands is later", () => {
    expect(markOf(undefined)).toEqual({ query: null, count: 0 });
    expect(isLaterRead(markOf(queryAt(1)), markOf(undefined))).toBe(true);
  });

  it("markOf reads the query's own count", () => {
    const q = queryAt(4);
    expect(markOf(q)).toEqual({ query: q, count: 4 });
  });
});
