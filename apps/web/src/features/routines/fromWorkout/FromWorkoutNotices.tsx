import type { WorkoutRoutineNotice } from "@sin/core";
import { useState } from "react";

import { InlineNotice } from "../../../ui/InlineNotice";
import { importNoticeText } from "../import/messages";
import { exercisesLeftOut, FROM_WORKOUT_NOTICE } from "./messages";

const noticeText = (notice: WorkoutRoutineNotice): string => (notice.code === "exercises-left-out" ? exercisesLeftOut(notice.names) : importNoticeText(notice));

/**
 * Spec 10.9 §5: above the pre-filled draft, as `ImportNotices` is above an import — the dismissible info line (a
 * polite status), then one warning per thing the mapping left out or cut (an alert, static copy with counts and
 * names already on the lifter's screen).
 */
export function FromWorkoutNotices({ notices }: { notices: readonly WorkoutRoutineNotice[] }) {
  const [infoOpen, setInfoOpen] = useState(true);
  return (
    <>
      {infoOpen ? <InlineNotice onDismiss={() => setInfoOpen(false)}>{FROM_WORKOUT_NOTICE}</InlineNotice> : null}
      {notices.map((notice) => (
        <InlineNotice key={notice.code} tone="warning">
          {noticeText(notice)}
        </InlineNotice>
      ))}
    </>
  );
}
