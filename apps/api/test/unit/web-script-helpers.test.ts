import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeChecker } from "../../../web/scripts/lib/checker.mjs";
import { stagingWebBlock } from "../../../web/scripts/lib/render-yaml-block.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const RENDER_YAML = readFileSync(join(ROOT, "render.yaml"), "utf8");

afterEach(() => vi.restoreAllMocks());

describe("refactor 2 PR 7 — makeChecker (the web scripts' check-and-fail lines)", () => {
  it("a passing check writes `<prefix>: ok — <message>` to stdout and leaves failed false", () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const checker = makeChecker("assert-x");
    checker.check(true, "it holds");
    expect(out.mock.calls).toEqual([["assert-x: ok — it holds\n"]]);
    expect(err).not.toHaveBeenCalled();
    expect(checker.failed).toBe(false);
  });

  it("a failing check writes `<prefix>: FAIL — <message>` to stderr, and failed stays true after a later pass", () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const checker = makeChecker("web-smoke");
    checker.check(false, "it broke");
    expect(err.mock.calls).toEqual([["web-smoke: FAIL — it broke\n"]]);
    expect(checker.failed).toBe(true);
    checker.check(true, "this one holds");
    expect(out.mock.calls).toEqual([["web-smoke: ok — this one holds\n"]]);
    expect(checker.failed).toBe(true);
  });

  it("check can be passed on unbound, as each script calls it `assert`", () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const checker = makeChecker("assert-x");
    const assert = checker.check;
    assert(false, "unbound");
    expect(checker.failed).toBe(true);
  });

  it("each checker keeps its own failed flag", () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const first = makeChecker("a");
    const second = makeChecker("b");
    first.check(false, "x");
    expect(first.failed).toBe(true);
    expect(second.failed).toBe(false);
  });
});

describe("refactor 2 PR 7 — stagingWebBlock (render.yaml's si-web-staging block)", () => {
  it("on today's render.yaml: from the service's name to `envVarGroups:`, the next top-level key", () => {
    const start = RENDER_YAML.indexOf("name: si-web-staging");
    const end = RENDER_YAML.indexOf("\nenvVarGroups:");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(stagingWebBlock(RENDER_YAML)).toBe(RENDER_YAML.slice(start, end));
  });

  it("ends at whatever top-level key follows the block", () => {
    const yaml = "services:\n  - type: web\n    name: si-web-staging\n    runtime: static\nother:\n  - x\n";
    expect(stagingWebBlock(yaml)).toBe("name: si-web-staging\n    runtime: static");
  });

  it("reads to the end of the file when the block is last (Review focus 5)", () => {
    const yaml = "services:\n  - type: web\n    name: si-web-staging\n    runtime: static\n";
    expect(stagingWebBlock(yaml)).toBe("name: si-web-staging\n    runtime: static\n");
  });

  it("ends at a column-0 comment line inside the block, as firebase-parity's reader always did", () => {
    const yaml = "services:\n  - type: web\n    name: si-web-staging\n# a note\n    runtime: static\n";
    expect(stagingWebBlock(yaml)).toBe("name: si-web-staging");
  });

  it("is null when there is no si-web-staging service", () => {
    expect(stagingWebBlock("services:\n  - type: web\n    name: si-api\n")).toBeNull();
  });
});
