import { createContext, useContext, useMemo, useState, type Dispatch, type SetStateAction } from "react";

/** The Workouts screen's one-line notice and the workout a write reported gone (Spec 06.1 §5.8). */
export interface WorkoutsNotices {
  readonly notice: string | null;
  readonly setNotice: Dispatch<SetStateAction<string | null>>;
  readonly gone: GoneSuspect | null;
  readonly setGone: Dispatch<SetStateAction<GoneSuspect | null>>;
  /**
   * BL-35: a workout a write reported gone whose check couldn't be made (offline, a failed or canceled read). The first
   * `/active` read that lands after `since` (`isLaterRead`) settles it: still live, it is forgotten; gone, it takes the
   * gone path then.
   */
  readonly suspect: GoneSuspect | null;
  readonly setSuspect: Dispatch<SetStateAction<GoneSuspect | null>>;
}

/** A workout and the active read's mark when it was noted; also the workout a write reported gone (minor 1085). */
export interface GoneSuspect {
  readonly id: string;
  readonly since: ReadMark;
  /** Spec 06.6 AC20: another tab changed the workout; its going is that tab's doing, not a conflict to track. */
  readonly elsewhere?: true;
}

/**
 * Minor 1338: where the `/active` read stood, as the query it was read from and that query's `dataUpdateCount`, never
 * a clock time (a device clock set back would hold a later read until it was stamped past the mark). The query object
 * is kept because removing the active entry (a finish) and reading again makes a new query whose count starts at 0.
 */
export interface ReadMark {
  readonly query: object | null;
  readonly count: number;
}

/** The mark of `query` now; no query yet is `{ query: null, count: 0 }`. */
export function markOf(query: { readonly state: { readonly dataUpdateCount: number } } | undefined): ReadMark {
  return { query: query ?? null, count: query?.state.dataUpdateCount ?? 0 };
}

/**
 * Whether `read` landed after `mark`: the same query with a higher count, or another query (made since). A read counts
 * only from `live`, the active query in the cache now, so neither a read with no query (the entry removed before the
 * check) nor one held from a query that has since been removed can pass for a later one (final review).
 */
export function isLaterRead(read: ReadMark, mark: ReadMark, live: object | null): boolean {
  if (read.query === null || read.query !== live) return false;
  return read.query !== mark.query || read.count > mark.count;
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
