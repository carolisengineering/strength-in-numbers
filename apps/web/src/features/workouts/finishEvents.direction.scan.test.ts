import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { stripTsComments } from "../../test/sourceScan";

const HERE = dirname(fileURLToPath(import.meta.url));
const importsFrom = (source: string) => [...source.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]!);

const FINISH_FILES = ["finishEvents.ts", "finishLanding.ts", "useWorkoutMutations.ts", "ActiveSession.tsx"];

describe("20.2 AC24 — direction", () => {
  it.each(FINISH_FILES)("%s imports nothing from features/hevy", (file) => {
    const specs = importsFrom(stripTsComments(readFileSync(join(HERE, file), "utf8")));
    expect(specs.filter((spec) => /(^|\/)hevy(\/|$)/.test(spec))).toEqual([]);
  });

  it("Spec 06.7 AC14: the landing effects are the one emitter; the tap's code never emits", () => {
    expect(stripTsComments(readFileSync(join(HERE, "finishLanding.ts"), "utf8"))).toContain("emitWorkoutFinished(");
    for (const file of ["useWorkoutMutations.ts", "ActiveSession.tsx"]) {
      expect(stripTsComments(readFileSync(join(HERE, file), "utf8"))).not.toContain("emitWorkoutFinished(");
    }
  });
});
