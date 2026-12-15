import { classifyApiError } from "../../api/classifyError";
import { makeReporter } from "../../observability/makeReporter";
import { isAccountDeleted, isSessionEnded } from "./accountDeleted";

/** The account requests that report (refactor 2 PR 3b §4.3). The export's saved file is `account-export`'s. */
export type AccountOp = "delete-account" | "export-account";

/**
 * Refactor 2 PR 3b §4.3: the shared rule (an `unknown` kind), less what the account screens already answer: a
 * `403 account-deleted` means "done" (Spec 12 D7), and an ended session is `onAuthLost`'s (AC10).
 */
export function accountReportable(error: unknown): boolean {
  return classifyApiError(error).kind === "unknown" && !isAccountDeleted(error) && !isSessionEnded(error);
}

export const reportAccountUnexpected = makeReporter<AccountOp>("account", accountReportable);
