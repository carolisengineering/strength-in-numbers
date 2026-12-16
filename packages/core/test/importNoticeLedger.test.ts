import { describe, expect, it } from "vitest";
import { ImportNoticeLedger } from "../src/importPlan.js";

describe("refactor 2 PR 6 — ImportNoticeLedger", () => {
  it("an empty ledger lists nothing", () => {
    expect(new ImportNoticeLedger().list()).toEqual([]);
  });

  it("count adds up: once, once, then 3 is 5", () => {
    const ledger = new ImportNoticeLedger();
    ledger.count("item-note-cut");
    ledger.count("item-note-cut");
    ledger.count("item-note-cut", 3);
    expect(ledger.list()).toEqual([{ code: "item-note-cut", count: 5 }]);
  });

  it("lists in IMPORT_NOTICE_ORDER, whatever order they were recorded in", () => {
    const ledger = new ImportNoticeLedger();
    ledger.set({ code: "sets-cut", names: ["A"] });
    ledger.set({ code: "name-cut" });
    ledger.count("items-left-out", 2);
    expect(ledger.list().map((n) => n.code)).toEqual(["name-cut", "items-left-out", "sets-cut"]);
  });

  it("set twice for one code: the second wins (review focus 2)", () => {
    const ledger = new ImportNoticeLedger();
    ledger.set({ code: "sets-cut", names: ["A"] });
    ledger.set({ code: "sets-cut", names: ["B", "C"] });
    expect(ledger.list()).toEqual([{ code: "sets-cut", names: ["B", "C"] }]);
  });

  it("a set notice with a count and names is listed as given", () => {
    const ledger = new ImportNoticeLedger();
    const notice = { code: "sections-left-out", count: 2, names: ["X", "Y"] } as const;
    ledger.set(notice);
    expect(ledger.list()).toEqual([notice]);
  });

  it("count after a set notice of the same code adds to its count, as the closures did (review focus 1)", () => {
    // Today's closures: `count: (prev && "count" in prev ? prev.count : 0) + n`. Only count-only codes reach `count`, so
    // the prior notice is one `count` made or one `set` gave a count.
    const ledger = new ImportNoticeLedger();
    ledger.set({ code: "superset-split", count: 4 });
    ledger.count("superset-split");
    expect(ledger.list()).toEqual([{ code: "superset-split", count: 5 }]);
  });

  it("count forced onto a code set with names overwrites it with a bare count, as the closures did (review focus 1)", () => {
    const ledger = new ImportNoticeLedger();
    ledger.set({ code: "sections-left-out", count: 2, names: ["X"] });
    // @ts-expect-error only count-only codes are typed for count; forced here to pin today's overwrite
    ledger.count("sections-left-out");
    expect(ledger.list()).toEqual([{ code: "sections-left-out", count: 3 }]);
  });

  it("count takes only the count-only codes", () => {
    const ledger = new ImportNoticeLedger();
    // @ts-expect-error sections-left-out carries names, so it is recorded with set
    ledger.count("sections-left-out");
    // @ts-expect-error sets-cut carries names
    ledger.count("sets-cut");
    // @ts-expect-error name-cut carries nothing
    ledger.count("name-cut");
    expect(ledger.list().length).toBeGreaterThan(0);
  });
});
