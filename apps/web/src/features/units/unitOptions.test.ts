import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { UNIT_PREFERENCE_VALUES, WEIGHT_UNIT_VALUES } from "@sin/core";

import { filesUnder, stripTsComments } from "../../test/sourceScan";
import { DISTANCE_UNIT_OPTIONS, WEIGHT_UNIT_OPTIONS } from "./unitOptions";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../..");
const rel = (path: string) => relative(SRC, path).split("\\").join("/");

/** Whether a source builds its own unit list: minor 445's names, or (minor 1267) an option whose value is a unit. */
const buildsUnitList = (source: string): boolean =>
  /\bWEIGHT_UNIT_CHOICES\b|\bUNIT_OPTIONS\b|\boptionsOf\b/.test(source) || /\bvalue:\s*["'](?:kg|lb|m|km|mi|ft)["']/.test(source);

describe("minor 445 — one kg / lb list and one distance list", () => {
  it("minor 445: weight is kg then lb, each labeled by itself", () => {
    expect(WEIGHT_UNIT_OPTIONS).toEqual([
      { value: "kg", label: "kg" },
      { value: "lb", label: "lb" },
    ]);
  });

  it("minor 445: distance is m, km, mi, ft", () => {
    expect(DISTANCE_UNIT_OPTIONS.map((o) => o.value)).toEqual(["m", "km", "mi", "ft"]);
    for (const option of DISTANCE_UNIT_OPTIONS) expect(option.label).toBe(option.value);
  });

  it("minor 445: Profile's unit preference is the weight list", () => {
    expect([...UNIT_PREFERENCE_VALUES]).toEqual([...WEIGHT_UNIT_VALUES]);
  });

  it("minor 445: no other source builds a unit list", () => {
    const offenders = filesUnder(SRC, /\.tsx?$/)
      .map(rel)
      .filter((path) => !path.includes(".test.") && !path.startsWith("test/") && path !== "features/units/unitOptions.ts")
      .filter((path) => buildsUnitList(stripTsComments(readFileSync(join(SRC, path), "utf8"))));
    expect(offenders).toEqual([]);
  });

  it("minor 1267: a list of unit options under another name is found", () => {
    expect(buildsUnitList('const OPTS = [{ value: "kg", label: "kg" }];')).toBe(true);
  });
});
