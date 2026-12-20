import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkBudget, gzipTotal, recordNote, SENTRY_GROWTH_LIMIT } from "../../../web/scripts/lib/bundle-budget.mjs";
import { makeChecker } from "../../../web/scripts/lib/checker.mjs";
import { SENTRY_ORIGIN, sentryOriginProblems, stagingWebEnv } from "../../../web/scripts/lib/firebase-parity.mjs";
import { stagingWebBlock } from "../../../web/scripts/lib/render-yaml-block.mjs";
import { MAP_COMMENT_EXEMPT, SOURCE_MAP_COMMENT, sourceMapProblems } from "../../../web/scripts/lib/source-map-rules.mjs";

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

describe("Spec 13.1 AC27 — the bundle budget (gzipTotal, checkBudget)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  function folder(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "bundle-budget-"));
    dirs.push(dir);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    return dir;
  }
  const gz = (text: string) => gzipSync(Buffer.from(text), { level: 9 }).length;

  it("counts only the .js files directly in the folder, each gzipped at level 9", () => {
    const a = "const a = 1;\n".repeat(50);
    const b = "export function b() { return 2; }\n";
    const dir = folder({ "a.js": a, "b.js": b, "c.css": "body{}".repeat(100), "a.js.map": "{}".repeat(100) });
    mkdirSync(join(dir, "nested"));
    writeFileSync(join(dir, "nested", "d.js"), "let d = 4;");
    expect(gzipTotal(dir)).toBe(gz(a) + gz(b));
  });

  it("a folder with no .js file is a failure, not a pass at 0", () => {
    expect(() => gzipTotal(folder({ "c.css": "body{}" }))).toThrow(/no \.js file/);
  });

  it("a total equal to the maximum passes", () => {
    expect(checkBudget(411_574, { max_gzip_bytes: 411_574 })).toBeNull();
  });

  it("one byte over fails", () => {
    expect(checkBudget(411_575, { max_gzip_bytes: 411_574 })).not.toBeNull();
  });

  it("the failure names both sizes in KiB and how to record an intended growth", () => {
    const message = checkBudget(420_000, { max_gzip_bytes: 411_574 });
    expect(message).toContain("410.16 KiB");
    expect(message).toContain("401.93 KiB");
    expect(message).toContain("if this growth is intended, run `pnpm --filter @sin/web run assert:bundle-budget --record`");
  });

  it("--record says how far the size is above the pre-Sentry baseline, with no warning within 30 KiB", () => {
    expect(SENTRY_GROWTH_LIMIT).toBe(30_720);
    const note = recordNote(433_541, { before_sentry_gzip_bytes: 411_770 });
    expect(note).toContain("21.26 KiB over before_sentry_gzip_bytes");
    expect(note).not.toMatch(/WARNING/);
  });

  it("--record warns past 30 KiB over the baseline: AC27's limit is a spec question, not a --record", () => {
    const note = recordNote(411_770 + 30_721, { before_sentry_gzip_bytes: 411_770 });
    expect(note).toMatch(/WARNING/);
    expect(note).toContain("Spec 13.1 §6.2");
    expect(recordNote(411_770 + 30_720, { before_sentry_gzip_bytes: 411_770 })).not.toMatch(/WARNING/);
  });
});

describe("Spec 13.1 AC28 — sentryOriginProblems (one Sentry ingest origin in connect-src, the DSN's)", () => {
  const ORIGIN = "https://o4512625145413632.ingest.us.sentry.io";
  const DSN = `https://cd044a30d3ef4b6c098d8601b3bed5fa@o4512625145413632.ingest.us.sentry.io/4512625760665600`;
  const BASE = ["'self'", "https://si-api-ft2f.onrender.com", "https://dev-gncuqvfir0wv0t4l.us.auth0.com", "https://api.hevyapp.com"];

  it("the DSN's own origin, once, is no problem", () => {
    expect(sentryOriginProblems([...BASE, ORIGIN], DSN)).toEqual([]);
    expect(SENTRY_ORIGIN.test(ORIGIN)).toBe(true);
  });

  it.each([
    ["no Sentry origin", BASE, /no Sentry/],
    ["two of them", [...BASE, ORIGIN, "https://o1.ingest.us.sentry.io"], /2 Sentry/],
    ["a wildcard ingest host", [...BASE, "https://*.ingest.us.sentry.io"], /not one Sentry US ingest origin/],
    ["a wildcard sentry.io", [...BASE, "https://*.sentry.io"], /not one Sentry US ingest origin/],
    ["another region", [...BASE, "https://o4512625145413632.ingest.de.sentry.io"], /not one Sentry US ingest origin/],
    ["a different organization's origin", [...BASE, "https://o1.ingest.us.sentry.io"], /DSN/],
  ])("%s is named", (_name, tokens, problem) => {
    const problems = sentryOriginProblems(tokens, DSN);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join("\n")).toMatch(problem);
  });

  it("no DSN to compare with still checks the origin's form", () => {
    expect(sentryOriginProblems([...BASE, ORIGIN], undefined)).toEqual([]);
    expect(sentryOriginProblems([...BASE, "https://*.sentry.io"], undefined).length).toBeGreaterThan(0);
  });

  it("the rollback value (a blank DSN) compares nothing, so the CSP may keep its origin while tracking is off", () => {
    expect(sentryOriginProblems([...BASE, ORIGIN], "")).toEqual([]);
    expect(stagingWebEnv(RENDER_YAML.replace(`value: ${DSN}`, 'value: ""'), "VITE_SENTRY_DSN")).toBe("");
  });

  it("a DSN that doesn't parse is named", () => {
    expect(sentryOriginProblems([...BASE, ORIGIN], "not a dsn").join("\n")).toMatch(/DSN/);
  });

  it.each([
    ["a key the app refuses (a hyphen)", `https://cd04-4a30@o4512625145413632.ingest.us.sentry.io/4512625760665600`],
    ["a secret part", `https://cd044a30:secret@o4512625145413632.ingest.us.sentry.io/4512625760665600`],
    ["a project id that isn't a number", `https://cd044a30@o4512625145413632.ingest.us.sentry.io/web`],
    ["no project id", `https://cd044a30@o4512625145413632.ingest.us.sentry.io/`],
    ["a query", `https://cd044a30@o4512625145413632.ingest.us.sentry.io/4512625760665600?x=1`],
    ["http", `http://cd044a30@o4512625145413632.ingest.us.sentry.io/4512625760665600`],
  ])("a DSN the app would refuse at start-up (%s) is named, though its origin matches", (_name, dsn) => {
    // The sender's own rules (sentryClient.ts parseDsn): otherwise a typo turns tracking off with only a console warning.
    expect(sentryOriginProblems([...BASE, ORIGIN], dsn).join("\n")).toMatch(/DSN the app would refuse/);
  });

  it("stagingWebEnv never reads past a bare value: into the next line", () => {
    const yaml = RENDER_YAML.replace(`value: ${DSN}`, "value:");
    expect(stagingWebEnv(yaml, "VITE_SENTRY_DSN")).toBeUndefined();
  });

  it("stagingWebEnv reads render.yaml's VITE_SENTRY_DSN, and its origin is the one connect-src names", () => {
    const dsn = stagingWebEnv(RENDER_YAML, "VITE_SENTRY_DSN");
    expect(dsn).toBe(DSN);
    expect(new URL(dsn!).origin).toBe(ORIGIN);
    expect(stagingWebEnv(RENDER_YAML, "VITE_NOT_THERE")).toBeUndefined();
    expect(stagingWebEnv(RENDER_YAML, "VITE_AUTH0_CLIENT_ID")).toBeUndefined();
  });
});

describe("Spec 13.1 AC30 — sourceMapProblems (no source map or map link is served)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  function dist(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "source-maps-"));
    dirs.push(dir);
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    return dir;
  }
  const WORKER = "auth0-spa-js.worker.production.js";

  it("the comment rule and the one exemption are the design's", () => {
    expect(SOURCE_MAP_COMMENT.source).toBe("^\\/\\/[#@] sourceMappingURL=");
    expect(SOURCE_MAP_COMMENT.flags).toBe("m");
    expect([...MAP_COMMENT_EXEMPT]).toEqual([WORKER]);
  });

  it("a .map file is one problem, named by its path", () => {
    const problems = sourceMapProblems(dist({ "assets/a.js": "x", "assets/a.js.map": "{}" }));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(join("assets", "a.js.map"));
  });

  it.each([
    ["a JS comment line (//#)", "assets/a.js", "x=1;\n//# sourceMappingURL=a.js.map"],
    ["a JS comment line (//@)", "assets/a.js", "x=1;\n//@ sourceMappingURL=a.js.map"],
    ["an HTML comment line", "index.html", "<html>\n//# sourceMappingURL=index.map\n</html>"],
  ])("%s is one problem", (_what, name, text) => {
    const problems = sourceMapProblems(dist({ [name]: text }));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(join(...name.split("/")));
  });

  it.each([
    ["the Auth0 worker's own comment", WORKER, "x=1;\n//# sourceMappingURL=auth0-spa-js.worker.production.js.map"],
    ["the comment text mid-line (Auth0 SDK code)", "assets/a.js", 'x="//# sourceMappingURL="+s;'],
    ["a debug id comment", "assets/a.js", "x=1;\n//# debugId=0b7e0c3a-1f2d-4c5e-9a8b-7c6d5e4f3a2b"],
  ])("%s is no problem", (_what, name, text) => {
    expect(sourceMapProblems(dist({ [name]: text }))).toEqual([]);
  });

  it("a .map named after the worker is still a problem", () => {
    expect(sourceMapProblems(dist({ [WORKER]: "x", [`${WORKER}.map`]: "{}" }))).toHaveLength(1);
  });

  it("a nested map is found", () => {
    const problems = sourceMapProblems(dist({ "assets/sub/b.js.map": "{}" }));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(join("assets", "sub", "b.js.map"));
  });
});
