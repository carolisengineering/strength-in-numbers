import { milliToDecimalString } from "@sin/core";

// Refactor 2 PR 5 §2.5. Not in `util.ts`: `db/owner-url.ts` loads that, and deploy-prod runs it before `@sin/core` is
// built (test/unit/deploy-prod-import-graph.test.ts).

/**
 * Milli-units to a number, through the decimal string, so the number equals what Postgres `numeric::float8` gives on
 * the read path: the finish response and the GET agree (Spec 07.0 §6.7). `null` stays `null`; `0` is `0`.
 */
export function milliToNumber(milli: number): number;
export function milliToNumber(milli: number | null): number | null;
export function milliToNumber(milli: number | null): number | null {
  return milli === null ? null : Number(milliToDecimalString(milli));
}
