/**
 * A full commit SHA as GitHub and `/healthz` write it: 40 lower-case hex. `src/config.ts` keeps its own copy (`src` never
 * imports `scripts`), and `release-gate.ts`'s case-insensitive read of a typed `INPUT_SHA` is a different rule.
 */
export const FULL_SHA = /^[0-9a-f]{40}$/;
