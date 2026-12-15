import { makeReporter } from "../../observability/makeReporter";
import { accountReportable } from "../account/reportAccount";

/** The `me` requests that report (refactor 2 PR 3b §4.3): the gate's read and the Profile save. */
export type MeOp = "load-me" | "update-me";

/**
 * Refactor 2 PR 3b §4.3: the account screens' rule, under `me`: the gate answers a `403 account-deleted` with
 * `AccountDeleted`, and an ended session is `onAuthLost`'s.
 */
export const reportMeUnexpected = makeReporter<MeOp>("me", accountReportable);
