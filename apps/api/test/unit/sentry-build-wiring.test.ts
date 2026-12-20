import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { STAGING_SMOKE_JOB, STAGING_SMOKE_STEP } from "../../scripts/lib/release-gate.js";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const read = (rel: string) => readFileSync(`${repoRoot}${rel}`, "utf8");

type Step = { name?: string; run?: string; env?: Record<string, string> };
type Job = { name?: string; env?: Record<string, string>; steps: Step[] };
type Workflow = { env?: Record<string, string>; jobs: Record<string, Job> };
type EnvVar = { key: string; value?: string; sync?: boolean };
type Service = { name: string; envVars?: EnvVar[] };

const prodText = read(".github/workflows/deploy-prod.yml");
const ciText = read(".github/workflows/ci.yml");
const prod = parse(prodText) as Workflow;
const ci = parse(ciText) as Workflow;
const services = (parse(read("render.yaml")) as { services: Service[] }).services;
const service = (name: string): Service => {
  const found = services.find((s) => s.name === name);
  if (found === undefined) throw new Error(`render.yaml has no ${name}`);
  return found;
};
const envVar = (s: Service, key: string): EnvVar | undefined => s.envVars?.find((v) => v.key === key);

const SENTRY_KEYS = ["SENTRY_AUTH_TOKEN", "SENTRY_ORG", "SENTRY_PROJECT"];
const allSteps = (w: Workflow) => Object.values(w.jobs).flatMap((job) => job.steps);

/** Every key of every mapping in a parsed YAML document. */
function allKeys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) for (const item of value) allKeys(item, out);
  else if (value !== null && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) {
      out.push(key);
      allKeys(inner, out);
    }
  }
  return out;
}

describe("Spec 13.1 AC33 — where the upload token goes", () => {
  it("in deploy-prod, only 'Build the web' names SENTRY_AUTH_TOKEN, from the production Environment's secret", () => {
    const naming = allSteps(prod).filter((s) => s.env !== undefined && "SENTRY_AUTH_TOKEN" in s.env);
    expect(naming.map((s) => s.name)).toEqual(["Build the web"]);
    expect(naming[0]?.env?.SENTRY_AUTH_TOKEN).toBe("${{ secrets.SENTRY_AUTH_TOKEN }}");
    // The env key, the secret it reads, and the blank before the core build in the same step's run.
    expect(prodText.match(/SENTRY_AUTH_TOKEN/g)).toHaveLength(3);
    expect(naming[0]?.run?.match(/SENTRY_AUTH_TOKEN/g)).toHaveLength(1);
  });

  it("'Build the web' takes the org, project and web DSN from the Environment's variables", () => {
    const build = allSteps(prod).find((s) => s.name === "Build the web");
    expect(build?.env).toMatchObject({
      SENTRY_ORG: "${{ vars.SENTRY_ORG }}",
      SENTRY_PROJECT: "${{ vars.SENTRY_PROJECT }}",
      VITE_SENTRY_DSN: "${{ vars.VITE_SENTRY_DSN }}",
    });
  });

  it("'Build the web' still refuses a VITE_APP_ENV other than production first", () => {
    const build = allSteps(prod).find((s) => s.name === "Build the web");
    expect(build?.run?.split("\n")[0]).toMatch(/^\[ "\$VITE_APP_ENV" = "production" \] \|\| \{ echo "::error::/);
  });

  it("no workflow-level or job-level env in deploy-prod names a SENTRY_ key", () => {
    const envs = [prod.env ?? {}, ...Object.values(prod.jobs).map((job) => job.env ?? {})];
    for (const env of envs) expect(Object.keys(env).filter((k) => k.startsWith("SENTRY_"))).toEqual([]);
  });

  it("no VITE_ key anywhere carries a token", () => {
    for (const doc of [prod, ci, { services }]) expect(allKeys(doc).filter((k) => /^VITE_.*TOKEN/.test(k))).toEqual([]);
  });

  it("ci.yml names no SENTRY_ key, so PR builds and CI's web build stay token-free", () => {
    expect(ciText).not.toMatch(/SENTRY_(AUTH_TOKEN|ORG|PROJECT)/);
  });

  it("render.yaml's si-web-staging names the org and project, and keeps the token for the dashboard", () => {
    const web = service("si-web-staging");
    expect(envVar(web, "SENTRY_ORG")).toEqual({ key: "SENTRY_ORG", value: "carolisengineering" });
    expect(envVar(web, "SENTRY_PROJECT")).toEqual({ key: "SENTRY_PROJECT", value: "si-web" });
    expect(envVar(web, "SENTRY_AUTH_TOKEN")).toEqual({ key: "SENTRY_AUTH_TOKEN", sync: false });
  });

  it("render.yaml's buildCommand blanks the token for the install and the core build, so only the web build sees it", () => {
    const command = (service("si-web-staging") as Service & { buildCommand: string }).buildCommand;
    const steps = command.split(" && ");
    for (const step of steps.filter((s) => /pnpm (install|--filter @sin\/core)/.test(s))) expect(step, step).toMatch(/^SENTRY_AUTH_TOKEN= /);
    expect(steps.at(-1)).toBe("pnpm --filter @sin/web run build");
    expect(steps.some((s) => s.startsWith("SENTRY_AUTH_TOKEN= pnpm install"))).toBe(true);
  });

  it("deploy-prod's 'Build the web' blanks the token for the core build", () => {
    const build = allSteps(prod).find((s) => s.name === "Build the web");
    expect(build?.run).toContain("SENTRY_AUTH_TOKEN= pnpm --filter @sin/core run build && pnpm --filter @sin/web run build");
  });

  it("si-api has none of the three", () => {
    const api = service("si-api");
    for (const key of SENTRY_KEYS) expect(envVar(api, key), key).toBeUndefined();
  });

  it("the names the release gate reads are still in ci.yml", () => {
    const jobNames = Object.values(ci.jobs).map((job) => job.name);
    expect(jobNames).toContain(STAGING_SMOKE_JOB);
    const stepNames = allSteps(ci).map((s) => s.name);
    expect(stepNames).toContain(STAGING_SMOKE_STEP);
    expect(stepNames).toContain("Wait for staging to serve this commit");
  });
});
