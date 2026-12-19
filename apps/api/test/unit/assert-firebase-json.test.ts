import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkFirebaseParity } from "../../../web/scripts/lib/firebase-parity.mjs";
import { parseTfvars } from "../../../web/scripts/lib/prod-ids.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const RENDER_YAML = readFileSync(join(ROOT, "render.yaml"), "utf8");
const STAGING_API = "https://si-api-ft2f.onrender.com";
const PROD_API = "https://si-api-123456789012.us-central1.run.app";
const STAGING_CSP = /name:\s*Content-Security-Policy\s*\n\s*value:\s*"([^"]+)"/.exec(RENDER_YAML.slice(RENDER_YAML.indexOf("name: si-web-staging")))![1]!;
const PROD_CSP = STAGING_CSP.split(STAGING_API).join(PROD_API);

type Rule = { source: string; headers: { key: string; value: string }[] };
function firebase(over: { csp?: string; rules?: (r: Rule[]) => Rule[]; public?: string; site?: string; rewrite?: string } = {}) {
  const base: Rule[] = [
    {
      source: "**",
      headers: [
        { key: "Content-Security-Policy", value: over.csp ?? PROD_CSP },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
      ],
    },
    { source: "/assets/**", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
  ];
  return JSON.stringify({
    hosting: {
      site: over.site ?? "sin-prod",
      public: over.public ?? "dist",
      rewrites: [{ source: "**", destination: over.rewrite ?? "/index.html" }],
      headers: over.rules ? over.rules(base) : base,
    },
  });
}
const check = (firebaseJson: string) => checkFirebaseParity({ renderYaml: RENDER_YAML, firebaseJson, prodApiOrigin: PROD_API, stagingApiOrigin: STAGING_API, siteId: "sin-prod" });

describe("15 AC22 — checkFirebaseParity", () => {
  it("a matching pair has no problems", () => expect(check(firebase())).toEqual([]));
  it("a missing nosniff is named", () => {
    const problems = check(firebase({ rules: (r) => [{ ...r[0]!, headers: r[0]!.headers.filter((h) => h.key !== "X-Content-Type-Options") }, r[1]!] }));
    expect(problems.join("\n")).toMatch(/X-Content-Type-Options/);
  });
  it("a changed directive is named", () =>
    expect(check(firebase({ csp: PROD_CSP.replace("img-src 'self' data:", "img-src 'self' data: https:") })).join("\n")).toMatch(/img-src/));
  it("a wrong connect-src origin is named", () =>
    expect(check(firebase({ csp: PROD_CSP.split(PROD_API).join("https://evil.example") })).join("\n")).toMatch(/connect-src/));
  it("unsafe-inline is named", () =>
    expect(check(firebase({ csp: PROD_CSP.replace("style-src 'self'", "style-src 'self' 'unsafe-inline'") })).join("\n")).toMatch(/unsafe-inline/));
  it("the asset rule before the ** rule is named (Review Focus 4)", () =>
    expect(check(firebase({ rules: (r) => [r[1]!, r[0]!] })).join("\n")).toMatch(/order|after/));
  it("a wrong public dir is named", () => expect(check(firebase({ public: "build" })).join("\n")).toMatch(/public/));
  it("a wrong site id is named", () => expect(check(firebase({ site: "other" })).join("\n")).toMatch(/site/));
  it("a wrong rewrite is named", () => expect(check(firebase({ rewrite: "/404.html" })).join("\n")).toMatch(/rewrite/));
  it("a second ** Cache-Control rule is named", () =>
    expect(check(firebase({ rules: (r) => [...r, { source: "**", headers: [{ key: "Cache-Control", value: "no-store" }] }] })).join("\n")).toMatch(/Cache-Control/));
  it("unparseable JSON is a problem, not a throw", () => expect(check("{").length).toBeGreaterThan(0));
});

describe("15 AC22 / AC24 — parseTfvars", () => {
  it("reads quoted string values and ignores comments", () =>
    expect(parseTfvars('# a comment\nproject_id     = "sin-prod"\nproject_number = "123" # trailing\n')).toEqual({ project_id: "sin-prod", project_number: "123" }));
});

describe("15 AC22 — only the two Cache-Control rules (final review)", () => {
  it("a third Cache-Control rule on another source is named", () =>
    expect(check(firebase({ rules: (r) => [...r, { source: "**/*.html", headers: [{ key: "Cache-Control", value: "public, max-age=3600" }] }] })).join("\n")).toMatch(/\*\*\/\*\.html/));
});

describe("20.0 AC13 — connect-src names Hevy", () => {
  const HEVY = "https://api.hevyapp.com";
  const connect = (csp: string, f: (tokens: string[]) => string[]) =>
    csp.replace(/connect-src ([^;]+)/, (_m, list: string) => `connect-src ${f(list.trim().split(/\s+/)).join(" ")}`);

  it("render.yaml's staging CSP allows Hevy, and the matching Firebase CSP passes", () => {
    expect(STAGING_CSP).toMatch(/connect-src [^;]*https:\/\/api\.hevyapp\.com/);
    expect(check(firebase())).toEqual([]);
  });
  it("a Firebase CSP without the Hevy origin is named", () =>
    expect(check(firebase({ csp: connect(PROD_CSP, (t) => t.filter((x) => x !== HEVY)) })).join("\n")).toMatch(/connect-src/));
  it("another hevyapp.com origin is named", () =>
    expect(check(firebase({ csp: connect(PROD_CSP, (t) => [...t, "https://evil.hevyapp.com"]) })).join("\n")).toMatch(/connect-src/));
  it.each(["*", "https:"])("a wildcard %s is named", (token) =>
    expect(check(firebase({ csp: connect(PROD_CSP, (t) => [...t, token]) })).join("\n")).toMatch(/connect-src/));
});

describe("Spec 13.1 AC28 — connect-src names Sentry's ingest origin, and only that one", () => {
  const SENTRY = "https://o4512625145413632.ingest.us.sentry.io";
  const connect = (csp: string, f: (tokens: string[]) => string[]) =>
    csp.replace(/connect-src ([^;]+)/, (_m, list: string) => `connect-src ${f(list.trim().split(/\s+/)).join(" ")}`);

  it("render.yaml's staging CSP allows the ingest origin, and the matching Firebase CSP passes", () => {
    expect(STAGING_CSP).toMatch(/connect-src [^;]*https:\/\/o4512625145413632\.ingest\.us\.sentry\.io/);
    expect(check(firebase())).toEqual([]);
  });
  it("a Firebase CSP without the ingest origin is named", () =>
    expect(check(firebase({ csp: connect(PROD_CSP, (t) => t.filter((x) => x !== SENTRY)) })).join("\n")).toMatch(/connect-src/));
  it("another organization's ingest origin is named", () =>
    expect(check(firebase({ csp: connect(PROD_CSP, (t) => t.map((x) => (x === SENTRY ? "https://o1.ingest.us.sentry.io" : x))) })).join("\n")).toMatch(/connect-src|Sentry/));
  it("a sixth source is named", () =>
    expect(check(firebase({ csp: connect(PROD_CSP, (t) => [...t, "https://extra.example"]) })).join("\n")).toMatch(/connect-src/));
  it("the Auth0 lookup finds Auth0, not Sentry, whatever the order", () => {
    const sentryFirst = RENDER_YAML.replace(`connect-src 'self' ${STAGING_API}`, `connect-src 'self' ${SENTRY} ${STAGING_API}`).replace(` https://api.hevyapp.com ${SENTRY};`, " https://api.hevyapp.com;");
    expect(sentryFirst).not.toBe(RENDER_YAML);
    const csp = connect(PROD_CSP, (t) => ["'self'", SENTRY, ...t.filter((x) => x !== "'self'" && x !== SENTRY)]);
    expect(checkFirebaseParity({ renderYaml: sentryFirst, firebaseJson: firebase({ csp }), prodApiOrigin: PROD_API, stagingApiOrigin: STAGING_API, siteId: "sin-prod" })).toEqual([]);
  });
});
