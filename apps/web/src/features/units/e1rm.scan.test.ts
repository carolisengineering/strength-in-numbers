import { describe, expect, it } from "vitest";
import { readSource, stripTsComments } from "../../test/sourceScan";

const read = (p: string): string => readSource(import.meta.url, p);

describe("17.2 AC29 — e1RM is rounded wherever it is shown", () => {
  it("record lines and the Progress headline go through the type-aware formatter", () => {
    for (const p of ["../records/labels.ts", "../progress/exercises.ts"]) {
      const src = stripTsComments(read(p));
      expect(src, p).toMatch(/formatRecordByType\(/);
      expect(src, p).not.toMatch(/formatRecordValue\(/);
    }
  });
  it("the chart point readout rounds the est. 1RM metric", () => {
    expect(stripTsComments(read("../progress/metrics.ts"))).toMatch(/metric === "est1rm"[\s\S]*roundedE1rm\(/);
  });
});

describe("17.6 AC5 — no record arithmetic outside format.ts", () => {
  it("the ledger model and its components never subtract record values", () => {
    for (const p of ["../records/recordLedger.ts", "../records/RecordLedgerPanel.tsx", "../records/FirstTimeLines.tsx"]) {
      expect(stripTsComments(read(p)), p).not.toMatch(/value\s*-\s/i);
    }
  });
});
