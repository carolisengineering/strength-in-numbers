import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { WorkoutDetail } from "@sin/core";

import { track } from "../../observability/track";
import { findIncompleteWorkingSets } from "./incomplete";
import { finishRefusal } from "./outbox/finish";
import type { FinishOp } from "./outbox/ops";
import { WORKOUT_KEYS } from "./queries";
import { firstScrollOf } from "./refusalScroll";
import type { RefusedKind } from "./refusedDetail";
import { useWaitingFinish } from "./useWaitingFinish";

/**
 * The live screen's refused finish (refactor PR 12c): the refused finish op, the re-read that flags the incomplete sets,
 * and the banner's ref and scroll. No effect is declared after it in the screen, so its passive effects, the banner's
 * scroll among them, are the screen's last, and that scroll still follows the open-panel reveal. The banner's text and
 * markup stay in the screen, which builds the text from `refusedKind` and `rereadDone`.
 */
export function useRefusedFinish({
  workout,
  failedCount,
  flagAndScroll,
  refetchActive,
  mounted,
  ready = true,
}: {
  workout: WorkoutDetail;
  failedCount: number;
  flagAndScroll: (ids: readonly string[], from: WorkoutDetail | null) => void;
  refetchActive: () => Promise<void>;
  mounted: RefObject<boolean>;
  /**
   * Minor 1357 (code review): false while the screen waits for the shell's dock slot, as `useSessionReveal`'s; the
   * banner's scroll waits with the open's reveal, so it still comes after it.
   */
  ready?: boolean;
}): {
  refusedOp: FinishOp | null;
  refusedKind: RefusedKind | null;
  rereadDone: boolean;
  bannerRef: RefObject<HTMLDivElement | null>;
} {
  const queryClient = useQueryClient();
  // Minor 638: the refused op whose re-read set `flaggedIds`; until it matches, the banner says the lead alone.
  const [rereadFor, setRereadFor] = useState<string | null>(null);
  // Spec 06.7 AC29, §6.7: a refused finish op is the banner's memory; the workout is live again (AC19).
  const refusedFinish = useWaitingFinish(workout.id);
  const refusedOp = refusedFinish.failed ? refusedFinish.op : null;
  const refusedKind: RefusedKind | null = refusedOp === null ? null : finishRefusal(refusedOp, failedCount);
  // The server's 409 carries no ids (05.1 AC13): re-read (it may hold sets this screen hasn't seen), then flag them.
  // #440: only the latest refusal's re-read may flag rows. A Finish refused again (the op is replaced) or a dismissed
  // banner (no op) makes an earlier re-read stale, and it changes nothing when it lands.
  const refusedOpId = refusedOp?.id ?? null;
  const latestRefused = useRef<string | null>(null);
  // Written at commit, so a re-read resolving before this commit's passive effects still sees the new op (minor 1082).
  useLayoutEffect(() => {
    latestRefused.current = refusedOpId;
  });
  useEffect(() => {
    if (refusedKind !== "incomplete" || refusedOpId === null) return;
    void refetchActive().then(() => {
      if (!mounted.current || latestRefused.current !== refusedOpId) return;
      const fresh = queryClient.getQueryData<WorkoutDetail | null>(WORKOUT_KEYS.active);
      const ids = fresh ? findIncompleteWorkingSets(fresh) : [];
      track("finish_blocked", { incompleteCount: ids.length });
      flagAndScroll(ids, fresh ?? null); // minors 1079, 1125: the flags' source
      setRereadFor(refusedOpId);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per refused op
  }, [refusedKind, refusedOpId]);
  // The screen reveals the current panel on open (17.1 AC9), which leaves a banner at the top above the fold: bring the
  // refused banner into view once per refused op, after that reveal (a flagged row's own scroll still comes later).
  const bannerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    // Minor 637: once per op for the page, so a return to the workout keeps the reveal of the current panel.
    if (!ready || refusedOpId === null || !firstScrollOf(refusedOpId)) return;
    bannerRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [refusedOpId, ready]);

  return { refusedOp, refusedKind, rereadDone: rereadFor === refusedOpId, bannerRef };
}
