/**
 * Spec 10.7 AC38's stored result shape, shared by the result sheet's draft and the outbox's projection, so the outbox
 * needn't import the sheet's draft module (minor 869).
 */
import type { SectionResult, SetSectionResult } from "@sin/core";

/** A result body as the server stores it — every key present, `capped` false by default (Spec 10.7 AC38). */
export const asResult = (body: SetSectionResult): SectionResult => ({
  rounds: body.rounds ?? null,
  reps: body.reps ?? null,
  finishSeconds: body.finishSeconds ?? null,
  capped: body.capped ?? false,
});
/** Two results equal by value; `null` equals only `null`. */
export const sameResult = (a: SectionResult | null, b: SectionResult | null) =>
  a === null || b === null ? a === b : a.rounds === b.rounds && a.reps === b.reps && a.finishSeconds === b.finishSeconds && a.capped === b.capped;
