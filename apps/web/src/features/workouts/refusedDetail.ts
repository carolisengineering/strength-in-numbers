import { ALL_FIXED, REFUSED_OTHER, refusedBlocked, refusedIncomplete } from "./outbox/finishMessages";
import { START_CLOCK_MESSAGE } from "./useBeginWorkout";

/** Spec 06.7 AC29: why a finish was refused, as the banner reads it. */
export type RefusedKind = "blocked" | "incomplete" | "clock" | "other";

/**
 * The refused banner's detail after `REFUSED_LEAD`, or `null` for the lead alone.
 * - `blocked`: the status line's count of refused rows (minor 697: "things" unless every one is a set).
 * - `incomplete`: before this op's re-read lands, the lead alone (minor 638), except with no signal, where the paused
 *   re-read may not land for a while, so it still says to tap Finish again (minor 692). Once it lands (#439): a re-read
 *   that flagged nothing says to check and tap Finish again; otherwise the count of sets still flagged, `ALL_FIXED` once
 *   the drawn flags are all fixed, and the lead alone while the re-read's rows are a commit behind its flags (Spec 06.4
 *   AC3), so neither of the other two ever flashes.
 */
export function refusedDetailFor(input: {
  kind: RefusedKind;
  rereadDone: boolean;
  /** The sets still flagged (`useFlaggedRows`' `flagged`). */
  flagged: number;
  /** The sets the refusal flagged (`flaggedIds`). */
  flagsSet: number;
  flagsDrawn: boolean;
  online: boolean;
  refusedRows: number;
  refusedSets: number;
}): string | null {
  switch (input.kind) {
    case "blocked":
      return refusedBlocked(input.refusedRows, input.refusedSets);
    case "incomplete":
      if (!input.rereadDone) return input.online ? null : REFUSED_OTHER;
      if (input.flagsSet === 0) return REFUSED_OTHER;
      if (input.flagged > 0) return refusedIncomplete(input.flagged);
      return input.flagsDrawn ? ALL_FIXED : null;
    case "clock":
      return START_CLOCK_MESSAGE;
    case "other":
      return REFUSED_OTHER;
  }
}
