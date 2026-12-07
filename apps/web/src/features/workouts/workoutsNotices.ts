import { createContext, useContext, useMemo, useState, type Dispatch, type SetStateAction } from "react";

/** The Workouts screen's one-line notice and the workout a write reported gone (Spec 06.1 §5.8). */
export interface WorkoutsNotices {
  readonly notice: string | null;
  readonly setNotice: Dispatch<SetStateAction<string | null>>;
  readonly gone: GoneSuspect | null;
  readonly setGone: Dispatch<SetStateAction<GoneSuspect | null>>;
  /**
   * BL-35: a workout a write reported gone whose check couldn't be made (offline, a failed or canceled read). The first
   * `/active` read that lands after `since` (a `dataUpdatedAt`) settles it: still live, it is forgotten; gone, it takes
   * the gone path then.
   */
  readonly suspect: GoneSuspect | null;
  readonly setSuspect: Dispatch<SetStateAction<GoneSuspect | null>>;
}

/** A workout and the active read's `dataUpdatedAt` when it was noted; also the workout a write reported gone (minor 1085). */
export interface GoneSuspect {
  readonly id: string;
  readonly since: number;
}

/**
 * Spec 17.12 AC26 (code review): at desktop widths `/app/workouts` moves between the detail slot (a live workout's
 * single column) and the list pane (Start beside "Choose a routine"), which mounts a new `WorkoutsScreen`. The routines
 * layout holds the notices there, so "That workout was already finished or removed." survives the move. `null` (a
 * phone, or no layout) keeps them in the screen's own state, as before.
 */
export const WorkoutsNoticesContext = createContext<WorkoutsNotices | null>(null);

/** The layout's store: always created, and handed to the context only at desktop widths. */
export function useWorkoutsNoticesStore(): WorkoutsNotices {
  const [notice, setNotice] = useState<string | null>(null);
  const [gone, setGone] = useState<GoneSuspect | null>(null);
  const [suspect, setSuspect] = useState<GoneSuspect | null>(null);
  return useMemo(() => ({ notice, setNotice, gone, setGone, suspect, setSuspect }), [notice, gone, suspect]);
}

/** The layout's notices when it shares them, else this screen's own (seeded from `initialNotice`). */
export function useWorkoutsNotices(initialNotice: () => string | null): WorkoutsNotices {
  const shared = useContext(WorkoutsNoticesContext);
  const [notice, setNotice] = useState<string | null>(initialNotice);
  const [gone, setGone] = useState<GoneSuspect | null>(null);
  const [suspect, setSuspect] = useState<GoneSuspect | null>(null);
  return shared ?? { notice, setNotice, gone, setGone, suspect, setSuspect };
}
