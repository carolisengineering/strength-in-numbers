import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { parseErrorTrackingEnv } from "../../../src/error-tracking/config.js";

import { placeholderIds } from "../../../../web/scripts/lib/prod-ids.mjs";

const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const read = (path: string): string => readFileSync(`${ROOT}${path}`, "utf8");
/** HCL with its `#` comments removed. */
const hcl = (path: string): string => read(path).replace(/(^|\s)#.*$/gm, "$1");

const SENTRY_VARS = ["SENTRY_DSN", "SENTRY_ENVIRONMENT", "SENTRY_BOOT_CHECK"];

/** The text of the block that opens at `start` (its `{`), through its matching `}`. */
function blockAt(text: string, start: number): string {
  let depth = 0;
  for (let i = text.indexOf("{", start); i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}" && (depth -= 1) === 0) return text.slice(start, i + 1);
  }
  throw new Error("unclosed block");
}

describe("Spec 13.1 AC16 — staging's settings: on", () => {
  it("si-api sets SENTRY_ENVIRONMENT=staging and a DSN the parser accepts, and no SENTRY_BOOT_CHECK", () => {
    const doc = parse(read("render.yaml")) as { services: { name: string; envVars: { key?: string; value?: string }[] }[] };
    const api = doc.services.find((s) => s.name === "si-api")!;
    const env = Object.fromEntries(api.envVars.filter((e) => e.key !== undefined).map((e) => [e.key!, e.value]));
    expect(env.SENTRY_ENVIRONMENT).toBe("staging");
    expect(env).not.toHaveProperty("SENTRY_BOOT_CHECK");
    const config = parseErrorTrackingEnv({ SENTRY_DSN: env.SENTRY_DSN, SENTRY_ENVIRONMENT: env.SENTRY_ENVIRONMENT, NODE_ENV: "production" });
    expect(config).toMatchObject({ enabled: true, environment: "staging" });
  });
});

describe("Spec 13.1 AC16 — production's settings: empty until the owner sets a DSN", () => {
  it("run.tf names the three variables only inside one dynamic env block that depends on var.sentry_api_dsn", () => {
    const run = hcl("infra/run.tf");
    const starts = [...run.matchAll(/dynamic\s+"env"\s*\{/g)].map((m) => m.index);
    const sentryBlocks = starts.map((s) => blockAt(run, s)).filter((b) => /SENTRY_/.test(b));
    expect(sentryBlocks).toHaveLength(1);
    const block = sentryBlocks[0]!;
    expect(block).toMatch(/for_each\s*=[^\n]*var\.sentry_api_dsn/);
    for (const name of SENTRY_VARS) expect(block).toContain(`"${name}"`);
    expect(block).toMatch(/"SENTRY_ENVIRONMENT"\s*=\s*"production"/);
    expect(block).toMatch(/var\.sentry_boot_check/);
    const outside = run.replace(block, "");
    for (const name of SENTRY_VARS) expect(outside).not.toContain(name);
  });

  it("variables.tf: sentry_api_dsn a string defaulting to empty, sentry_boot_check a bool defaulting to false", () => {
    const vars = hcl("infra/variables.tf");
    const dsn = blockAt(vars, vars.indexOf('variable "sentry_api_dsn"'));
    expect(dsn).toMatch(/type\s*=\s*string/);
    expect(dsn).toMatch(/default\s*=\s*""/);
    const flag = blockAt(vars, vars.indexOf('variable "sentry_boot_check"'));
    expect(flag).toMatch(/type\s*=\s*bool/);
    expect(flag).toMatch(/default\s*=\s*false/);
  });

  it('prod.tfvars sets them to "" and false, and neither is a placeholder', () => {
    const tfvars = read("infra/prod.tfvars");
    expect(tfvars).toMatch(/^sentry_api_dsn\s*=\s*""\s*$/m);
    expect(tfvars).toMatch(/^sentry_boot_check\s*=\s*false\s*$/m);
    const listed = placeholderIds(tfvars);
    expect(listed).not.toContain("sentry_api_dsn");
    expect(listed).not.toContain("sentry_boot_check");
  });
});
