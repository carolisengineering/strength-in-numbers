import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const read = (rel: string) => readFileSync(`${repoRoot}${rel}`, "utf8");
type Step = { id?: string; name?: string; uses?: string; run?: string; if?: string; env?: Record<string, string>; with?: Record<string, unknown> };
type Job = { needs?: string | string[]; if?: string; environment?: string; env?: Record<string, string>; permissions?: Record<string, string>; steps: Step[]; outputs?: Record<string, string> };
type Workflow = { on: Record<string, unknown>; concurrency?: unknown; jobs: Record<string, Job> };
const ci = () => parse(read(".github/workflows/ci.yml")) as Workflow;
const prod = () => parse(read(".github/workflows/deploy-prod.yml")) as Workflow;
const text = (s: Step) => `${s.name ?? ""}\n${s.run ?? ""}\n${s.uses ?? ""}\n${JSON.stringify(s.with ?? {})}`;
const indexOf = (steps: Step[], pred: (s: Step) => boolean) => steps.findIndex(pred);
/** Issue 361: every job a pull request waits for; `publish` and the staging smoke wait for all of them. */
const CI_CHECK_JOBS = ["check", "unit", "api-coverage", "web", "web-coverage", "web-build", "integration", "docker"];

describe("15 AC10 — publish on merge", () => {
  it("needs every check job, runs only on a push to main, with an OIDC token", () => {
    const job = ci().jobs.publish!;
    expect(job.needs).toEqual(CI_CHECK_JOBS);
    expect(job.if).toBe("github.event_name == 'push' && github.ref == 'refs/heads/main'");
    expect(job.permissions).toEqual({ contents: "read", "id-token": "write" });
  });
  it("skips with a notice until GCP is configured, then builds with GIT_COMMIT and tags the full SHA", () => {
    const steps = ci().jobs.publish!.steps;
    expect(steps[0]!.run).toMatch(/::notice/);
    const build = steps.find((s) => s.uses?.startsWith("docker/build-push-action@"))!;
    expect(build.with).toMatchObject({ push: true, "build-args": "GIT_COMMIT=${{ github.sha }}", tags: "${{ vars.AR_IMAGE }}:${{ github.sha }}" });
    expect(steps.some((s) => /GITHUB_STEP_SUMMARY/.test(s.run ?? "") && /digest/.test(s.run ?? ""))).toBe(true);
  });
});

describe("15 AC13 / AC16 / AC17 — deploy-prod trigger, approval and concurrency", () => {
  it("runs only on workflow_dispatch with an optional sha", () => {
    const w = prod();
    expect(Object.keys(w.on)).toEqual(["workflow_dispatch"]);
    expect((w.on.workflow_dispatch as { inputs: { sha: { required: boolean } } }).inputs.sha.required).toBe(false);
  });
  it("one deploy at a time, never canceled", () => expect(prod().concurrency).toEqual({ group: "deploy-prod", "cancel-in-progress": false }));
  it("the gate refuses any ref but main; deploy waits in the production Environment", () => {
    const { gate, deploy } = prod().jobs;
    expect(gate!.if).toBe("github.ref == 'refs/heads/main'");
    expect(gate!.permissions).toEqual({ contents: "read", actions: "read", "id-token": "write" });
    expect(deploy!.environment).toBe("production");
    expect(deploy!.needs).toBe("gate");
  });
  it("the gate refuses placeholder production ids and runs the release gate", () => {
    const steps = prod().jobs.gate!.steps;
    expect(steps.some((s) => /check-prod-ids\.ts --strict/.test(s.run ?? ""))).toBe(true);
    expect(steps.some((s) => /release-gate\.ts/.test(s.run ?? ""))).toBe(true);
    expect(prod().jobs.gate!.outputs).toEqual({ sha: "${{ steps.decide.outputs.sha }}", digest: "${{ steps.decide.outputs.digest }}" });
  });
});

describe("15 AC15 / AC18 / AC19 / AC20 — the deploy job's order", () => {
  const steps = () => prod().jobs.deploy!.steps;
  it("checks out the gate's commit", () =>
    expect(steps().find((s) => s.uses?.startsWith("actions/checkout@"))!.with).toMatchObject({ ref: "${{ needs.gate.outputs.sha }}" }));
  it("the migration check is the first step after checkout, install and prisma generate, before any Google auth", () => {
    const s = steps();
    const migrate = indexOf(s, (x) => /check-migrate-status\.ts/.test(x.run ?? ""));
    const auth = indexOf(s, (x) => (x.uses ?? "").startsWith("google-github-actions/auth@"));
    expect(migrate).toBeGreaterThan(0);
    expect(migrate).toBeLessThan(auth);
    const before = s.slice(0, migrate).map(text).join("\n");
    expect(before).not.toMatch(/gcloud|firebase deploy/);
  });
  it("DATABASE_URL_PROD appears only in the migration step's env", () => {
    const raw = read(".github/workflows/deploy-prod.yml");
    expect(raw.match(/DATABASE_URL_PROD/g)).toHaveLength(1);
    expect(steps().find((s) => /check-migrate-status/.test(s.run ?? ""))!.env).toEqual({ OWNER_DATABASE_URL: "${{ secrets.DATABASE_URL_PROD }}" });
  });
  it("deploys the API by digest, never a tag, and asserts the revision", () => {
    const run = steps().map((s) => s.run ?? "").join("\n");
    expect(prod().jobs.deploy!.env).toEqual({ IMAGE: "${{ vars.AR_IMAGE }}@${{ needs.gate.outputs.digest }}" });
    expect(steps().find((s) => /gcloud run deploy/.test(s.run ?? ""))!.run).toMatch(/--image "\$IMAGE"/);
    expect(run).not.toMatch(/AR_IMAGE \}\}:/);
    expect(run).toMatch(/gcloud run services describe/);
  });
  it("API first, then the web build and Firebase deploy, then both smokes", () => {
    const s = steps();
    const api = indexOf(s, (x) => /gcloud run deploy/.test(x.run ?? ""));
    const build = indexOf(s, (x) => /--filter @sin\/web run build/.test(x.run ?? ""));
    const firebase = indexOf(s, (x) => /firebase deploy --only hosting/.test(x.run ?? ""));
    const apiSmoke = indexOf(s, (x) => /scripts\/smoke\.ts/.test(x.run ?? ""));
    const webSmoke = indexOf(s, (x) => /scripts\/smoke\.mjs/.test(x.run ?? ""));
    expect(api).toBeGreaterThan(0);
    expect([api < build, build < firebase, firebase < apiSmoke, firebase < webSmoke]).toEqual([true, true, true, true]);
    expect(s[firebase]!.run).toMatch(/pnpm --filter @sin\/web exec firebase/);
  });
  it("the web build carries the production VITE_* values and the commit; no Render origin may ship", () => {
    const build = steps().find((s) => /--filter @sin\/web run build/.test(s.run ?? ""))!;
    expect(build.env).toMatchObject({ VITE_APP_ENV: "${{ vars.VITE_APP_ENV }}", SIN_COMMIT: "${{ needs.gate.outputs.sha }}" });
    // The Environment variable must say production, or the build refuses to run.
    expect(build.run).toMatch(/\[ "\$VITE_APP_ENV" = "production" \]/);
    expect(steps().some((s) => /onrender\.com/.test(s.run ?? "") && /grep/.test(s.run ?? ""))).toBe(true);
  });
  it("the smokes check the commit, CORS and the Firebase headers", () => {
    const api = steps().find((s) => /scripts\/smoke\.ts/.test(s.run ?? ""))!;
    const web = steps().find((s) => /scripts\/smoke\.mjs/.test(s.run ?? ""))!;
    expect(api.env).toMatchObject({ EXPECT_COMMIT: "${{ needs.gate.outputs.sha }}", SMOKE_WEB_ORIGIN: "${{ vars.PROD_WEB_BASE_URL }}" });
    expect(web.env).toMatchObject({ WEB_SMOKE_HOST: "firebase", WEB_SMOKE_EXPECT_COMMIT: "${{ needs.gate.outputs.sha }}" });
  });
  it("a summary runs whatever happened", () => expect(steps().at(-1)!.if).toBe("always()"));
});

describe("15 AC21 — an image removed during the approval wait fails with its reason (#164)", () => {
  const steps = () => prod().jobs.deploy!.steps;
  it("re-checks the gate's digest after the deployer's Google auth, before the API deploy", () => {
    const s = steps();
    const gcloud = indexOf(s, (x) => (x.uses ?? "").startsWith("google-github-actions/setup-gcloud@"));
    const check = indexOf(s, (x) => /gcloud artifacts docker images describe "\$IMAGE"/.test(x.run ?? ""));
    const api = indexOf(s, (x) => /gcloud run deploy/.test(x.run ?? ""));
    expect([gcloud >= 0, gcloud < check, check < api]).toEqual([true, true, true]);
    // The job-level IMAGE (see AC18's test) is the one reference both steps use.
    expect(s[check]!.env).toBeUndefined();
  });
  it("names the cleanup policy only for a not-found answer, and fails the job either way", () => {
    const run = steps().find((x) => /gcloud artifacts docker images describe/.test(x.run ?? ""))!.run!;
    expect(run).toMatch(/\*not_found\* \| \*"not found"\*\) echo "::error::.*cleanup policy/);
    expect(run).toMatch(/\*\) echo "::error::could not look up/);
    expect(run).toMatch(/exit 1/);
  });
});

describe("15 D13 — CI never applies Terraform", () => {
  it("no terraform apply in .github/", () => {
    const dir = `${repoRoot}.github/workflows/`;
    const files = existsSync(dir) ? readdirSync(dir) : [];
    expect(files.filter((f) => /terraform\s+(-chdir=\S+\s+)?apply/.test(read(`.github/workflows/${f}`)))).toEqual([]);
  });
});

describe("15 AC3 / AC20 — final review fixes", () => {
  it("one publish is one registry version: no provenance or SBOM attestations", () => {
    const build = ci().jobs.publish!.steps.find((s) => s.uses?.startsWith("docker/build-push-action@"))!;
    expect(build.with).toMatchObject({ provenance: false, sbom: false });
  });
  it("the release record names the approver from the run's approval history", () => {
    const deploy = prod().jobs.deploy!;
    expect(deploy.permissions).toMatchObject({ actions: "read" });
    expect(deploy.steps.at(-1)!.run).toMatch(/actions\/runs\/\$\{?GITHUB_RUN_ID\}?\/approvals/);
  });
});

describe("Minor 80 — deploy-prod generates no Prisma client", () => {
  it("no step runs prisma generate or carries a placeholder DATABASE_URL; migrate status still comes right after install", () => {
    const steps = prod().jobs.deploy!.steps;
    expect(steps.some((s) => /prisma generate/.test(s.run ?? ""))).toBe(false);
    expect(steps.some((s) => /placeholder/.test(String(s.env?.["DATABASE_URL"] ?? "")))).toBe(false);
    const install = indexOf(steps, (s) => /pnpm install --frozen-lockfile/.test(s.run ?? ""));
    expect(steps[install + 1]!.name).toBe("No unapplied migrations");
  });
});

describe("issue 361 — CI job layout", () => {
  /** A step that runs a test suite, in any spelling: a package's `test…` script, a recursive run, or Vitest itself. */
  const RUNS_TESTS = /\bvitest\b|pnpm (?:-r|--recursive)\b.*\btest|pnpm (?:run )?test\b|--filter \S+ (?:run )?test/;
  /** A step that runs the web suite: the web package's own script, or a run of every package. */
  const RUNS_WEB_TESTS = /pnpm (?:-r|--recursive)\b.*\btest|pnpm (?:run )?test\b|--filter @sin\/web (?:run )?test|@sin\/web\b.*\bvitest/;
  it.each(["pnpm test", "pnpm run test:unit", "pnpm -r run test:unit", "pnpm --recursive test", "pnpm --filter @sin/web test:unit", "pnpm --filter @sin/web run test:coverage", "pnpm test:unit", "pnpm --filter @sin/web exec vitest run"])(
    "%s counts as running the web suite",
    (run) => expect(RUNS_WEB_TESTS.test(run) && RUNS_TESTS.test(run)).toBe(true),
  );
  it.each(["pnpm run lint", "pnpm run typecheck", "pnpm --filter @sin/core run build", "pnpm --filter @sin/api exec prisma validate"])("%s is not a test run", (run) =>
    expect(RUNS_TESTS.test(run) || RUNS_WEB_TESTS.test(run)).toBe(false),
  );
  const runs = (job: string) => ci().jobs[job]!.steps.map((s) => s.run ?? "");
  it("publish and the staging smoke wait for every check job", () => {
    expect(ci().jobs.publish!.needs).toEqual(CI_CHECK_JOBS);
    expect(ci().jobs.smoke!.needs).toEqual(CI_CHECK_JOBS);
  });
  it("check holds the static checks, in order, and runs no tests", () => {
    const steps = ci().jobs.check!.steps;
    expect(steps.some((s) => RUNS_TESTS.test(s.run ?? ""))).toBe(false);
    const order = [
      indexOf(steps, (s) => s.run === "pnpm run lint"),
      indexOf(steps, (s) => s.run === "pnpm run typecheck"),
      indexOf(steps, (s) => s.run === "pnpm run core:purity"),
      indexOf(steps, (s) => s.name === "openapi drift check"),
      indexOf(steps, (s) => s.name === "prisma validate (schema only — never connects)"),
    ];
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it("unit runs the core, loadtest and API unit tests, and nothing from the web app", () => {
    const run = runs("unit");
    for (const pkg of ["@sin/core", "@sin/loadtest"]) expect(run).toContain(`pnpm --filter ${pkg} run test:unit`);
    expect(run).toContain("pnpm --filter @sin/api run test:unit --shard=${{ matrix.shard }}/2");
    expect(run.some((r) => /@sin\/web/.test(r) || RUNS_WEB_TESTS.test(r))).toBe(false);
  });
  it("unit generates the Prisma client and builds core before any test runs", () => {
    const run = runs("unit");
    const firstTest = run.findIndex((r) => /test:unit/.test(r));
    const generate = run.indexOf("pnpm --filter @sin/api exec prisma generate");
    const build = run.indexOf("pnpm --filter @sin/core run build");
    expect(generate).toBeGreaterThanOrEqual(0);
    expect(build).toBeGreaterThanOrEqual(0);
    expect(Math.max(generate, build)).toBeLessThan(firstTest);
  });
  it("unit is two shards that both report: the API suite is split, core and loadtest run in the first only", () => {
    const job = ci().jobs.unit! as Job & { strategy?: unknown };
    expect(job.strategy).toEqual({ "fail-fast": false, matrix: { shard: [1, 2] } });
    const once = job.steps.filter((s) => /@sin\/(core|loadtest) run test:unit/.test(s.run ?? ""));
    expect(once.map((s) => s.if)).toEqual(["matrix.shard == 1", "matrix.shard == 1"]);
    expect(job.steps.find((s) => /@sin\/api run test:unit/.test(s.run ?? ""))!.if).toBeUndefined();
  });
  it("api-coverage runs the whole API unit suite once with coverage, so the 90% gates see all of it (minor 727)", () => {
    const job = ci().jobs["api-coverage"]! as Job & { strategy?: unknown; "continue-on-error"?: unknown };
    // One run, not shards: Vitest applies the gates to what one run saw.
    expect(job.strategy).toBeUndefined();
    expect(job.if).toBeUndefined();
    expect(job["continue-on-error"]).toBeUndefined();
    for (const step of job.steps as (Step & { "continue-on-error"?: unknown })[]) {
      expect(step.if).toBeUndefined();
      expect(step["continue-on-error"]).toBeUndefined();
    }
    const run = runs("api-coverage");
    expect(run.filter((r) => RUNS_TESTS.test(r))).toEqual(["pnpm --filter @sin/api run test:coverage"]);
    const test = run.indexOf("pnpm --filter @sin/api run test:coverage");
    const generate = run.indexOf("pnpm --filter @sin/api exec prisma generate");
    const build = run.indexOf("pnpm --filter @sin/core run build");
    expect(Math.min(generate, build)).toBeGreaterThanOrEqual(0);
    expect(Math.max(generate, build)).toBeLessThan(test);
  });
  it("the API coverage script runs the unit suite with coverage, and the config holds the four gates at 90% (minor 727)", () => {
    const scripts = (JSON.parse(read("apps/api/package.json")) as { scripts: Record<string, string> }).scripts;
    expect(scripts["test:coverage"]).toBe("vitest run test/unit --coverage");
    const config = read("apps/api/vitest.config.ts");
    for (const gated of ["src/auth/**/*.ts", "src/plugins/auth.ts", "src/repositories/user.ts", "src/plugins/rate-limit.ts"]) {
      expect(config).toContain(`"${gated}": { lines: 90, functions: 90 },`);
    }
    // A switch that turned the gates off would have to show up here.
    expect(config.match(/\bthresholds\b/g)).toHaveLength(1);
    expect(config).toContain("thresholds: {");
  });
  it("integration is six shards that all report, each running its share of the suite", () => {
    const job = ci().jobs.integration! as Job & { strategy?: unknown };
    expect(job.strategy).toEqual({ "fail-fast": false, matrix: { shard: [1, 2, 3, 4, 5, 6] } });
    const test = job.steps.find((s) => /test:integration/.test(s.run ?? ""))!;
    expect(test.run).toBe("pnpm --filter @sin/api run test:integration --shard=${{ matrix.shard }}/6");
    expect(test.env).toEqual({ RUN_INTEGRATION: "1" });
  });
  /** The web app imports @sin/core's built dist, so the build is a step before the job's first test step. */
  const coreBuildComesFirst = (job: string): boolean => {
    const run = runs(job);
    const build = run.indexOf("pnpm --filter @sin/core run build");
    return build >= 0 && build < run.findIndex((r) => RUNS_TESTS.test(r));
  };
  const WEB_SHARDS = 8;
  const BLOB_DIR = "apps/web/.vitest-reports";
  it("the web suite's steps are in two jobs only: the shards run it, the coverage job merges their reports", () => {
    const jobs = Object.entries(ci().jobs).filter(([, job]) => job.steps.some((s) => RUNS_WEB_TESTS.test(s.run ?? "")));
    expect(jobs.map(([id]) => id)).toEqual(["web", "web-coverage"]);
  });
  it("web is eight shards that all report, each running its share of the suite with coverage and no gates", () => {
    const job = ci().jobs.web! as Job & { strategy?: unknown };
    expect(job.strategy).toEqual({ "fail-fast": false, matrix: { shard: Array.from({ length: WEB_SHARDS }, (_, i) => i + 1) } });
    const tests = job.steps.filter((s) => RUNS_TESTS.test(s.run ?? ""));
    expect(tests.map((s) => s.run)).toEqual([`pnpm --filter @sin/web run test:shard --shard=\${{ matrix.shard }}/${WEB_SHARDS}`]);
    // A shard sees a fraction of the suite, so the 90% gates are off in it (apps/web/vitest.config.ts).
    expect(tests[0]!.env).toEqual({ SIN_WEB_SHARD: "1" });
    expect(coreBuildComesFirst("web")).toBe(true);
  });
  it("each web shard hands its report to the coverage job, and a shard with no report fails", () => {
    const steps = ci().jobs.web!.steps;
    const test = indexOf(steps, (s) => RUNS_TESTS.test(s.run ?? ""));
    const upload = steps[test + 1]!;
    expect(upload.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/);
    expect(upload.with).toEqual({
      name: "web-blob-${{ matrix.shard }}",
      path: `${BLOB_DIR}/`,
      "include-hidden-files": true,
      "if-no-files-found": "error",
      // A re-run of the whole run uploads each shard's report again under the same name.
      overwrite: true,
      "retention-days": 1,
    });
  });
  it("web-coverage waits for every shard, merges their reports in one job, applies the 90% gates, then counts the test files", () => {
    const job = ci().jobs["web-coverage"]! as Job & { strategy?: unknown };
    expect(job.needs).toEqual(["web"]);
    expect(job.strategy).toBeUndefined();
    const steps = job.steps;
    const download = indexOf(steps, (s) => /^actions\/download-artifact@[0-9a-f]{40}$/.test(s.uses ?? ""));
    expect(steps[download]!.with).toEqual({ pattern: "web-blob-*", path: BLOB_DIR, "merge-multiple": true });
    const merge = indexOf(steps, (s) => s.run === "pnpm --filter @sin/web run test:merge");
    const count = indexOf(steps, (s) => s.run === "node apps/web/scripts/assert-merged-tests.mjs");
    expect(download).toBeGreaterThanOrEqual(0);
    expect(download).toBeLessThan(merge);
    expect(merge).toBeLessThan(count);
    // The gates are on here: nothing in this job may set the shard switch.
    expect(JSON.stringify(job)).not.toContain("SIN_WEB_SHARD");
    expect(JSON.stringify((ci() as Workflow & { env?: unknown }).env ?? {})).not.toContain("SIN_WEB_SHARD");
    expect(coreBuildComesFirst("web-coverage")).toBe(true);
  });
  it("the web scripts: a shard writes a blob report with coverage; the merge reads them, with coverage, and writes the list the count reads", () => {
    const scripts = (JSON.parse(read("apps/web/package.json")) as { scripts: Record<string, string> }).scripts;
    expect(scripts["test:shard"]).toBe("vitest run --coverage --coverage.reporter=text-summary --reporter=default --reporter=blob");
    expect(scripts["test:merge"]).toBe("vitest run --merge-reports --coverage --reporter=default --reporter=json --outputFile.json=./.vitest-merged.json");
    expect(scripts["test:coverage"]).toBe("vitest run --coverage");
  });
  it("the web Vitest config takes its coverage provider and its gates from coverage-gates.ts, and from nowhere else", () => {
    const config = read("apps/web/vitest.config.ts");
    expect(config).toContain('import { COVERAGE_PROVIDER, coverageGates } from "./coverage-gates";');
    expect(config.match(/\bprovider:.*$/gm)).toEqual(["provider: COVERAGE_PROVIDER,"]);
    expect(config.match(/\bthresholds\b.*$/gm)).toEqual(["thresholds: coverageGates(process.env),"]);
  });
  it.each(["web", "web-coverage", "web-build"])("%s can't be skipped or allowed to fail, as a job or step by step", (id) => {
    const job = ci().jobs[id]! as Job & { "continue-on-error"?: unknown };
    expect(job.if).toBeUndefined();
    expect(job["continue-on-error"]).toBeUndefined();
    for (const step of job.steps as (Step & { "continue-on-error"?: unknown })[]) {
      expect(step.if).toBeUndefined();
      expect(step["continue-on-error"]).toBeUndefined();
    }
  });
  it("web-build typechecks, builds and checks the build, and runs no tests", () => {
    const run = runs("web-build");
    expect((ci().jobs["web-build"] as Job & { strategy?: unknown }).strategy).toBeUndefined();
    expect(run.some((r) => RUNS_TESTS.test(r))).toBe(false);
    const order = [
      "pnpm --filter @sin/core run build",
      "pnpm --filter @sin/web run typecheck",
      "pnpm --filter @sin/web run build",
      "node apps/web/scripts/assert-build-output.mjs",
      "node apps/web/scripts/assert-render-yaml.mjs",
      "node apps/web/scripts/assert-firebase-json.mjs",
      "node apps/web/scripts/assert-css-tokens.mjs",
    ].map((command) => run.indexOf(command));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it("a new push cancels that pull request's run; each main commit keeps its own", () => {
    expect(ci().concurrency).toEqual({
      group: "ci-${{ github.event.pull_request.number || github.sha }}",
      "cancel-in-progress": "${{ github.event_name == 'pull_request' }}",
    });
  });
});

describe("minor 490 — an apt outage warns instead of failing the browser smoke", () => {
  type E2eStep = Step & { "continue-on-error"?: unknown; "timeout-minutes"?: unknown };
  const steps = () => ci().jobs.e2e!.steps as E2eStep[];

  it("minor 490: the browser download and its system packages are separate steps", () => {
    const all = steps();
    const browser = indexOf(all, (s) => /playwright install chromium/.test(s.run ?? ""));
    const deps = indexOf(all, (s) => /playwright install-deps chromium/.test(s.run ?? ""));
    expect(browser).toBeGreaterThanOrEqual(0);
    expect(deps).toBeGreaterThan(browser);
    expect(all[deps]!.run).toMatch(/for i in 1 2 3/);
    expect(all[deps]!["continue-on-error"]).toBe(true);
    // minor 1321: a hung apt mirror can't hold the job; the warning ends the step cleanly (no exit-1 annotation)
    expect(all[deps]!["timeout-minutes"]).toBe(10);
    expect(all[deps]!.run).toMatch(/::warning[^\n]*\n\s*exit 0\s*$/);
    for (const s of all) expect(s.run ?? "").not.toContain("--with-deps");
  });

  it("Review Focus 4: the tests step can still fail the job", () => {
    const all = steps();
    const tests = indexOf(all, (s) => s.run === "pnpm --filter @sin/web run e2e");
    expect(tests).toBeGreaterThan(indexOf(all, (s) => /playwright install-deps chromium/.test(s.run ?? "")));
    expect(tests).toBeGreaterThan(indexOf(all, (s) => /playwright install chromium/.test(s.run ?? "")));
    expect(all[tests]!["continue-on-error"]).toBeUndefined();
    expect(all[tests]!.run).not.toContain("||");
  });
});

