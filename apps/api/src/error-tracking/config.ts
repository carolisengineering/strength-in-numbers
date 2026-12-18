/**
 * Spec 13.1 §8: the API's error-tracking settings, read from the environment. A sibling of `telemetry/config.ts`, not
 * part of `AppConfig`: a Sentry mistake never fails config validation or stops the API. A bad value means "off", with
 * the reason logged once by the tracker (AC1).
 */
import { resolveCommit } from "../config.js";

/** Why tracking is off, in the order the checks run: the first that fails is the reason. */
export type DisabledReason = "no_dsn" | "test_env" | "bad_environment" | "bad_dsn" | "wrong_region";

export type ErrorTrackingConfig =
  | { enabled: false; reason: DisabledReason; bootCheck: boolean }
  | { enabled: true; dsn: string; environment: "staging" | "production"; release: string | undefined; bootCheck: boolean };

/** The US region's ingest hosts (D1): `o<org>.ingest.us.sentry.io`. */
const US_INGEST_SUFFIX = ".ingest.us.sentry.io";

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** Whether `dsn` is an `https` DSN with a public key and a numeric project id. */
function dsnParses(dsn: string): URL | null {
  let url: URL;
  try {
    url = new URL(dsn);
  } catch {
    return null;
  }
  // The key as Sentry's own DSN parser takes it (word characters only), and no secret part (the old, private form):
  // a key it refuses would otherwise log "enabled", print the DSN through console.error and fail every send.
  return url.protocol === "https:" && /^\w+$/.test(url.username) && url.password === "" && /^\/\d+$/.test(url.pathname) ? url : null;
}

/** Spec 13.1 AC1, AC3, AC13: the settings, or why tracking is off. Never throws. */
export function parseErrorTrackingEnv(env: Record<string, unknown>): ErrorTrackingConfig {
  const bootCheck = env.SENTRY_BOOT_CHECK === "1";
  const off = (reason: DisabledReason): ErrorTrackingConfig => ({ enabled: false, reason, bootCheck });
  const dsn = text(env.SENTRY_DSN);
  if (dsn === "") return off("no_dsn");
  if (env.NODE_ENV === "test") return off("test_env");
  const environment = env.SENTRY_ENVIRONMENT;
  if (environment !== "staging" && environment !== "production") return off("bad_environment");
  const url = dsnParses(dsn);
  if (url === null) return off("bad_dsn");
  if (!url.hostname.endsWith(US_INGEST_SUFFIX)) return off("wrong_region");
  const commit = resolveCommit(env);
  return { enabled: true, dsn, environment, release: commit === "dev" ? undefined : commit, bootCheck };
}
