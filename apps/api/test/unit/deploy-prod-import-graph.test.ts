import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Refactor 2 PR 5 (code review): deploy-prod runs `scripts/check-migrate-status.ts` right after `pnpm install`, before
 * `@sin/core` is built (its `exports` point at `dist/`) and with no generated Prisma client. So nothing that script
 * loads at runtime may import either package. `import type` is erased, so it doesn't count.
 */
const API_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const FORBIDDEN = ["@sin/core", "@prisma/client"];

/** The module specifiers of a file's runtime imports and re-exports (not `import type` / `export type`). */
function runtimeSpecifiers(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/^\s*(import|export)\s+(type\s+)?[^;]*?\bfrom\s+["']([^"']+)["']/gms)) {
    if (!m[2]) out.push(m[3]!);
  }
  for (const m of text.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) out.push(m[1]!);
  return out;
}

/** Every package the files reached from `entry` through relative runtime imports import, with the file that does. */
function packagesReachedFrom(entry: string): { file: string; pkg: string }[] {
  const seen = new Set<string>();
  const found: { file: string; pkg: string }[] = [];
  const queue = [resolve(API_ROOT, entry)];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of runtimeSpecifiers(readFileSync(file, "utf8"))) {
      if (spec.startsWith(".")) {
        const target = resolve(dirname(file), spec.replace(/\.js$/, ".ts"));
        if (existsSync(target)) queue.push(target);
      } else {
        found.push({ file: file.slice(API_ROOT.length), pkg: spec });
      }
    }
  }
  return found;
}

describe("refactor 2 PR 5 — what deploy-prod loads before it builds", () => {
  it("the reader skips import type and follows a multi-line import", () => {
    expect(runtimeSpecifiers('import type { A } from "@sin/core";\nimport {\n  b,\n} from "./b.js";\nimport "./c.js";')).toEqual(["./b.js", "./c.js"]);
  });

  it("scripts/check-migrate-status.ts reaches neither @sin/core nor @prisma/client", () => {
    const reached = packagesReachedFrom("scripts/check-migrate-status.ts");
    expect(reached.length).toBeGreaterThan(0);
    expect(reached.filter(({ pkg }) => FORBIDDEN.some((f) => pkg === f || pkg.startsWith(`${f}/`)))).toEqual([]);
  });
});
