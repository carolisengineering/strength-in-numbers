/**
 * Refactor 2 PR 3a §3.2 — every source a report may name: the feature (or store) that owns the operation that
 * failed. `observability/reportUnexpected.test.ts`'s scan checks every report call against this list and its
 * operation tables. React-free; Spec 13.1's sender reads it too.
 */
export const REPORT_SOURCES = [
  "app",
  "api-schema",
  "account-export",
  "catalog-storage",
  "catalog-sync-schema",
  "exercises",
  "history",
  "hevy",
  "hevy-import",
  "hevy-send",
  "progress",
  "records",
  "routine-import",
  "routines",
  "workout-drafts",
  "workout-outbox",
  "workout-rest",
  "workout-storage",
  "workouts",
] as const;

export type ReportSource = (typeof REPORT_SOURCES)[number];

/**
 * The tag names a report may carry beside `source` and `op`, each a static value: `path` a route template,
 * `request_id` the client-minted id, `reason` a storage failure's literal. The thrown type's name is the description's
 * (`describeError`), never a tag. Spec 13.1's sender keeps only these.
 */
export const REPORT_TAG_KEYS = ["path", "request_id", "reason"] as const;

export type ReportTagKey = (typeof REPORT_TAG_KEYS)[number];

/** What a storage report's site was doing; the stores' operations, shared by every storage source. */
export type StorageOp = "read" | "write" | "remove";
