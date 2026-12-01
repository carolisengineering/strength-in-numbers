/**
 * The metric names and threshold keys the CLI (thresholds, report) and the k6 script share. If they drifted, the report
 * would read zeros for every step and nothing would fail, so both sides build them here.
 */

/** k6 `Rate`: a 5xx or a status 0 (see `countsAsServerError`). */
export const SERVER_ERRORS = "server_errors";
/** k6 `Counter`: a 429. */
export const RATE_LIMITED = "rate_limited";

/** Step k's three threshold keys. Only `phase=measure` requests carry a `step` number (Spec 16 AC10). */
export function stepKeys(k: number): { save: string; errors: string; limited: string } {
  return {
    save: `http_req_duration{name:set_save,phase:measure,step:${k}}`,
    errors: `${SERVER_ERRORS}{phase:measure,step:${k}}`,
    limited: `${RATE_LIMITED}{phase:measure,step:${k}}`,
  };
}
