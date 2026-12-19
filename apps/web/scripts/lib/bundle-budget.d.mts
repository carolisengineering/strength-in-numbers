// Types for bundle-budget.mjs (imported by the API's unit tests).
export function gzipTotal(dir: string): number;
export function checkBudget(total: number, budget: { max_gzip_bytes: number }): string | null;
export const SENTRY_GROWTH_LIMIT: number;
export function recordNote(total: number, budget: { before_sentry_gzip_bytes: number }): string;
