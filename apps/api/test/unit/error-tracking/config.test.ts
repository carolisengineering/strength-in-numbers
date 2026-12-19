import { describe, expect, it } from "vitest";

import { parseErrorTrackingEnv } from "../../../src/error-tracking/config.js";

const DSN = "https://k@o1.ingest.us.sentry.io/2";
const GOOD = { SENTRY_DSN: DSN, SENTRY_ENVIRONMENT: "staging", NODE_ENV: "production" };
const SHA = "0123456789abcdef0123456789abcdef01234567";

const reasonOf = (env: Record<string, unknown>) => {
  const config = parseErrorTrackingEnv(env);
  return config.enabled ? "enabled" : config.reason;
};

describe("Spec 13.1 AC1 — the API's tracking is off unless every setting is right", () => {
  it.each([
    [{}, "no_dsn"],
    [{ SENTRY_DSN: "  ", SENTRY_ENVIRONMENT: "staging" }, "no_dsn"],
    [{ ...GOOD, NODE_ENV: "test" }, "test_env"],
    [{ SENTRY_DSN: DSN, NODE_ENV: "production" }, "bad_environment"],
    [{ ...GOOD, SENTRY_ENVIRONMENT: "local" }, "bad_environment"],
    [{ ...GOOD, SENTRY_ENVIRONMENT: "Staging" }, "bad_environment"],
    [{ ...GOOD, SENTRY_DSN: "nope" }, "bad_dsn"],
    [{ ...GOOD, SENTRY_DSN: "http://k@o1.ingest.us.sentry.io/2" }, "bad_dsn"],
    [{ ...GOOD, SENTRY_DSN: "https://o1.ingest.us.sentry.io/2" }, "bad_dsn"],
    [{ ...GOOD, SENTRY_DSN: "https://k@o1.ingest.us.sentry.io/abc" }, "bad_dsn"],
    // Final review: a key Sentry's own parser refuses (it takes \w+) would log "enabled", fail every send and print the
    // DSN through console.error; a key with a secret part is the old, private form.
    [{ ...GOOD, SENTRY_DSN: "https://ab-cd@o1.ingest.us.sentry.io/2" }, "bad_dsn"],
    [{ ...GOOD, SENTRY_DSN: "https://k%21@o1.ingest.us.sentry.io/2" }, "bad_dsn"],
    [{ ...GOOD, SENTRY_DSN: "https://k:secret@o1.ingest.us.sentry.io/2" }, "bad_dsn"],
    [{ ...GOOD, SENTRY_DSN: "https://k@o1.ingest.de.sentry.io/2" }, "wrong_region"],
    [{ ...GOOD, SENTRY_DSN: "https://k@ingest.us.sentry.io.example.com/2" }, "wrong_region"],
    [GOOD, "enabled"],
  ])("%j → %s", (env, reason) => {
    expect(reasonOf(env)).toBe(reason);
  });

  it("a value that isn't a string counts as missing", () => {
    expect(reasonOf({ SENTRY_DSN: 42 })).toBe("no_dsn");
  });

  it("the first failing check names the reason, in DisabledReason's order", () => {
    expect(reasonOf({ SENTRY_DSN: "nope", SENTRY_ENVIRONMENT: "local", NODE_ENV: "test" })).toBe("test_env");
    expect(reasonOf({ SENTRY_DSN: "nope", SENTRY_ENVIRONMENT: "local", NODE_ENV: "production" })).toBe("bad_environment");
  });

  it("an enabled config carries the DSN and the environment", () => {
    expect(parseErrorTrackingEnv({ ...GOOD, SENTRY_ENVIRONMENT: "production" })).toMatchObject({
      enabled: true,
      dsn: DSN,
      environment: "production",
    });
  });
});

describe("Spec 13.1 AC3 — the release is the commit, or absent", () => {
  it("is SIN_COMMIT, else RENDER_GIT_COMMIT", () => {
    expect(parseErrorTrackingEnv({ ...GOOD, SIN_COMMIT: SHA })).toMatchObject({ release: SHA });
    expect(parseErrorTrackingEnv({ ...GOOD, RENDER_GIT_COMMIT: SHA })).toMatchObject({ release: SHA });
  });

  it("is undefined when resolveCommit says dev", () => {
    const config = parseErrorTrackingEnv({ ...GOOD, RENDER_GIT_COMMIT: "not-a-sha" });
    expect(config.enabled && config.release).toBeUndefined();
  });
});

describe("Spec 13.1 AC13 — the boot-check flag", () => {
  it("is true only for SENTRY_BOOT_CHECK=1, and is reported when tracking is off too", () => {
    expect(parseErrorTrackingEnv({ ...GOOD, SENTRY_BOOT_CHECK: "1" }).bootCheck).toBe(true);
    expect(parseErrorTrackingEnv({ ...GOOD, SENTRY_BOOT_CHECK: "true" }).bootCheck).toBe(false);
    expect(parseErrorTrackingEnv(GOOD).bootCheck).toBe(false);
    expect(parseErrorTrackingEnv({ SENTRY_BOOT_CHECK: "1" })).toEqual({ enabled: false, reason: "no_dsn", bootCheck: true });
  });
});
