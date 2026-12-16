import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Refactor 2 PR 5 §2.6: the section row mapper lives with the columns, so the two workout repositories don't import each other. */
const source = (file: string) => readFileSync(new URL(`../../src/repositories/${file}`, import.meta.url), "utf8");

/** Every module specifier an `import … from "…"` (or `export … from "…"`) statement names. */
function importedModules(text: string): string[] {
  return [...text.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+["']([^"']+)["']/gms)].map((m) => m[1]!);
}

describe("refactor 2 PR 5 §2.6 — no import cycle between the workout repositories", () => {
  it("the reader sees a multi-line import", () => {
    expect(importedModules('import {\n  a,\n  b,\n} from "./x.js";\nimport type { c } from "./y.js";')).toEqual(["./x.js", "./y.js"]);
  });

  it("workout-section.prisma.ts imports nothing from workout.prisma.ts", () => {
    expect(importedModules(source("workout-section.prisma.ts"))).not.toContain("./workout.prisma.js");
  });

  it("workout-columns.ts imports neither workout repository", () => {
    const modules = importedModules(source("workout-columns.ts"));
    expect(modules).not.toContain("./workout.prisma.js");
    expect(modules).not.toContain("./workout-section.prisma.js");
  });
});
