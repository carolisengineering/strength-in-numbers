import { createContext, useSyncExternalStore, type RefObject } from "react";
import type { SetEntry } from "@sin/core";

import { noSubscribe } from "../../ui/noSubscribe";
import { setListed } from "./undoOffer";

/** Spec 17.9 AC25: Delete set's confirm, drawn by `DockBar` in the session bar's place. */
export interface DockConfirm {
  question: string;
  deleting: boolean;
  keep(): void;
  onDelete(): void;
  keepRef: RefObject<HTMLButtonElement | null>;
}

export interface DockEditState {
  /**
   * The logged set loaded into the dock, its exercise, the control that opened it and its card; `null` while the dock
   * shows the new set's panel. Cancel gives focus back to the opener (the row, or a failed row's Edit), else to the row
   * found by its key in the card (a queued set's row is redrawn when its key swaps), else to the bar.
   */
  editing: { set: SetEntry; exerciseId: string; from: HTMLElement | null; card: HTMLElement | null } | null;
  confirm: DockConfirm | null;
}

export interface DockEditStore {
  getSnapshot(): DockEditState;
  subscribe(listener: () => void): () => void;
  /**
   * A tap on a logged row (design item 2): load it, switch to it, close an unchanged edit of it, or keep a changed edit,
   * which tells the `onRefused` listeners (the screen says "Save or cancel set N first").
   */
  begin(set: SetEntry, exerciseId: string, from?: HTMLElement | null, card?: HTMLElement | null): void;
  /** Called with the kept edit's set when `begin` keeps a changed edit; returns the unsubscribe. */
  onRefused(listener: (kept: SetEntry) => void): () => void;
  end(): void;
  /** Whether the loaded edit's values differ from the set's; read only by `begin`, so it notifies nobody. */
  setDirty(dirty: boolean): void;
  publishConfirm(confirm: DockConfirm | null): void;
  /** Design call 7: after a save or a delete, the bar's button takes focus when it next renders (once). */
  requestBarFocus(): void;
  /** True once after `requestBarFocus`; the bar's button calls it in a layout effect. */
  takeBarFocus(): boolean;
}

const IDLE: DockEditState = { editing: null, confirm: null };

/**
 * Spec 17.9 Phase B (§6.3): the dock's edit, a value plus `subscribe` like the `logAction` store, so a tap on a row
 * re-renders the dock and the cards that read it, not the screen. One store per `ActiveSession`.
 */
export function createDockEditStore(): DockEditStore {
  let state = IDLE;
  let dirty = false;
  let barFocus = false;
  const listeners = new Set<() => void>();
  const refusedListeners = new Set<(kept: SetEntry) => void>();
  const set = (next: DockEditState) => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    begin(row, exerciseId, from = null, card = null) {
      const editing = state.editing;
      if (editing !== null && dirty) {
        // A changed edit stays until it is saved or canceled (AC24); the screen says why nothing changed.
        for (const listener of [...refusedListeners]) listener(editing.set);
        return;
      }
      dirty = false;
      if (editing !== null && setListed([editing.set], row)) set(IDLE); // the same row again, unchanged: close it
      else set({ editing: { set: row, exerciseId, from, card }, confirm: null });
    },
    onRefused(listener) {
      refusedListeners.add(listener);
      return () => {
        refusedListeners.delete(listener);
      };
    },
    end() {
      dirty = false;
      if (state !== IDLE) set(IDLE);
    },
    setDirty(next) {
      dirty = next;
    },
    requestBarFocus() {
      barFocus = true;
    },
    takeBarFocus() {
      const wanted = barFocus;
      barFocus = false;
      return wanted;
    },
    publishConfirm(confirm) {
      if (state.confirm === confirm) return;
      set({ ...state, confirm });
    },
  };
}

export const DockEditContext = createContext<DockEditStore | null>(null);

const IDLE_SNAPSHOT = (): DockEditState => IDLE;

export function useDockEdit(store: DockEditStore | null): DockEditState {
  return useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getSnapshot ?? IDLE_SNAPSHOT);
}

/**
 * The edit alone: its object is kept when only the confirm changes (`publishConfirm` spreads the state), so the screen
 * and the cards don't re-render on the confirm's open, busy and close (review minor).
 */
export function useDockEditing(store: DockEditStore | null): DockEditState["editing"] {
  return useSyncExternalStore(store?.subscribe ?? noSubscribe, () => (store ? store.getSnapshot().editing : null));
}
