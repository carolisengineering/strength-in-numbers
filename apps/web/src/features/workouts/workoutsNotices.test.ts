import { describe, expect, it } from "vitest";

import { isLaterRead, markOf } from "./workoutsNotices";

const queryAt = (dataUpdateCount: number) => ({ state: { dataUpdateCount } });

describe("minor 1338 — a later read is known by its count and its query, never the clock", () => {
  it("the same query: only a higher count is later", () => {
    const q = queryAt(0);
    expect(isLaterRead({ query: q, count: 3 }, { query: q, count: 2 }, q)).toBe(true);
    expect(isLaterRead({ query: q, count: 2 }, { query: q, count: 2 }, q)).toBe(false);
    expect(isLaterRead({ query: q, count: 1 }, { query: q, count: 2 }, q)).toBe(false);
  });

  it("a query made again (removed after a finish, then read) counts as later, whatever its count", () => {
    const made = queryAt(1);
    expect(isLaterRead({ query: made, count: 1 }, { query: queryAt(5), count: 5 }, made)).toBe(true);
  });

  it("a mark taken with no query yet: the first read that lands is later", () => {
    expect(markOf(undefined)).toEqual({ query: null, count: 0 });
    const q = queryAt(1);
    expect(isLaterRead(markOf(q), markOf(undefined), q)).toBe(true);
  });

  it("markOf reads the query's own count", () => {
    const q = queryAt(4);
    expect(markOf(q)).toEqual({ query: q, count: 4 });
  });

  // Final review: a different query is later only when it is the one in the cache now.
  it("a read with no query (the entry removed before the check) is never later", () => {
    expect(isLaterRead(markOf(undefined), markOf(queryAt(1)), null)).toBe(false);
  });

  it("a read from a query that has since been removed is not later than a mark on the new one", () => {
    const removed = queryAt(3);
    const live = queryAt(0);
    expect(isLaterRead({ query: removed, count: 3 }, { query: live, count: 0 }, live)).toBe(false);
  });
});
