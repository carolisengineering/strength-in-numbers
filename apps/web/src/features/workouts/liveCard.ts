import { createContext, useContext } from "react";

import type { RowSync } from "./outbox/project";
import { useScreenMode } from "./screenMode";
import type { GoneReason } from "./sessionErrors";

/**
 * The card's screen-wide values (refactor PR 12d): the same for every card on the live screen, so `ActiveSession`
 * provides them once around its list instead of passing them to each card. Each field is typed as the card's prop was.
 */
export interface LiveCard {
  /** Per-row sync state from the outbox projection (Spec 06.2 AC14); synced rows are absent. */
  readonly sync?: ReadonlyMap<string, RowSync>;
  /** Working sets the server refused to finish over (§5.6): marked with visible "Needs data" text. */
  readonly flaggedIds: ReadonlySet<string>;
  /** The session's first flagged set (in display order): its row gets `firstFlaggedRef`, for scroll-into-view. */
  readonly firstFlaggedId?: string | null;
  readonly firstFlaggedRef?: (node: HTMLButtonElement | null) => void;
  /** The session's first failed row gets `failedRowRef` (the status line's "Show"). */
  readonly firstFailedId?: string | null;
  readonly failedRowRef?: (node: HTMLElement | null) => void;
  readonly onDiscardOp?: (opId: string) => void;
  /** The workout is gone or finished elsewhere (§5.8 gone path); `reason` feeds `workout_conflict`. */
  readonly onGone: (reason: GoneReason) => void;
  /** Spec 17.5 AC8, minor 711: a sheet from this card (a set, Add set, the note) is open (`true`) or closed (`false`). */
  readonly onOverlayChange?: (open: boolean) => void;
}

export const LiveCardContext = createContext<LiveCard | null>(null);

/**
 * A card on the edit screen, which provides no context: what that screen passed before, no flags and a gone path that
 * does nothing. Every other value is absent, so the card's own defaults apply (no sync state, no flagged or failed
 * row). In live mode a card with no provider throws instead (minor 981): before refactor PR 12d, `onGone` was a
 * required prop.
 */
export const NO_LIVE_CARD: LiveCard = Object.freeze({
  flaggedIds: new Set<string>() as ReadonlySet<string>,
  onGone: () => {},
});

export function useLiveCard(): LiveCard {
  const value = useContext(LiveCardContext);
  const mode = useScreenMode();
  if (value) return value;
  if (mode.kind === "edit") return NO_LIVE_CARD;
  throw new Error("A live card needs LiveCardContext");
}
