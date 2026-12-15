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
  // Refactor 2 PR 3b §4.1: the window nets.
  "window",
  // Refactor 2 PR 3b §4.3: the me gate and Profile save; the account delete and export request.
  "me",
  "account",
  // Refactor 2 PR 3b §4.3: a forced sign-out, a failed sign-in and a login that can't start.
  "auth",
  // Refactor 2 PR 3b §4.4: a device preference the device's storage refused; a logout clear that failed.
  "device-preference",
  "user-data",
] as const;

export type ReportSource = (typeof REPORT_SOURCES)[number];

/**
 * The tag names a report may carry beside `source` and `op`, each a static value: `path` a route template,
 * `request_id` the client-minted id, `reason` a storage failure's literal; refactor 2 PR 3b's CSP net adds `directive` (a
 * directive name, else `other`) and `blocked_origin` (an origin or a browser keyword, never a path or query); its auth
 * reports add `code` (an Auth0 code from `AUTH_ERROR_CODES`, else `other`, `auth/authErrorCode.ts`), and its device
 * preference reports `preference` (the preference's literal name: `theme`, `keep-awake`, `hevy-auto-push`). The thrown
 * type's name is the description's (`describeError`), never a tag. Spec 13.1's sender keeps only these.
 */
export const REPORT_TAG_KEYS = ["path", "request_id", "reason", "directive", "blocked_origin", "code", "preference"] as const;

export type ReportTagKey = (typeof REPORT_TAG_KEYS)[number];

/** What a storage report's site was doing; the stores' operations, shared by every storage source. */
export type StorageOp = "read" | "write" | "remove";
