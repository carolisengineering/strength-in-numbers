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
   * The logged set loaded into the dock, its exercise, and the card it was tapped in (Cancel gives its row focus back,
   * found by the row's key, since a queued set's row is redrawn when its key swaps); `null` while the dock shows the
   * new set's panel.
   */
  editing: { set: SetEntry; exerciseId: string; card: HTMLElement | null } | null;
  confirm: DockConfirm | null;
}

export interface DockEditStore {
  getSnapshot(): DockEditState;
  subscribe(listener: () => void): () => void;
  /** A tap on a logged row (design item 2): load it, switch to it, close an unchanged edit of it, or keep a changed edit. */
  begin(set: SetEntry, exerciseId: string, card?: HTMLElement | null): void;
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
    begin(row, exerciseId, card = null) {
      const editing = state.editing;
      if (editing !== null && dirty) return; // a changed edit stays until it is saved or canceled (AC24)
      dirty = false;
      if (editing !== null && setListed([editing.set], row)) set(IDLE); // the same row again, unchanged: close it
      else set({ editing: { set: row, exerciseId, card }, confirm: null });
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
