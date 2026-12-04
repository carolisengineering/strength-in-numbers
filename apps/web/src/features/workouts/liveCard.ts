import { createContext, useContext } from "react";

import type { RowSync } from "./outbox/project";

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
  readonly onGone: (reason: "gone" | "finished") => void;
  /** Spec 17.5 AC8, minor 711: a sheet from this card (a set, Add set, the note) is open (`true`) or closed (`false`). */
  readonly onOverlayChange?: (open: boolean) => void;
}

export const LiveCardContext = createContext<LiveCard | null>(null);

/**
 * A card with no provider, on the edit screen: what that screen passed before, no flags and a gone path that does
 * nothing. Every other value is absent, so the card's own defaults apply (no sync state, no flagged or failed row).
 */
export const NO_LIVE_CARD: LiveCard = Object.freeze({
  flaggedIds: new Set<string>() as ReadonlySet<string>,
  onGone: () => {},
});

export function useLiveCard(): LiveCard {
  return useContext(LiveCardContext) ?? NO_LIVE_CARD;
}
