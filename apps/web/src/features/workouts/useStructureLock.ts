import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

/**
 * The screen's synchronous structure guard (React state would not have updated before a second tap lands), shared
 * with the section hooks and `useTimedGrouping`. Spec 10.8 AC8: reading `current` is also true while the workout's
 * regroup queue saves, so Add, Remove and the section actions wait for it. Writing `current` sets only the screen's
 * own flag (`own`). A regroup checks `own` and never takes the lock: the queue puts regroups in order itself, and
 * `run` resolves only when the whole queue stops, so holding the lock across it would turn every second tap away.
 */
export interface StructureLock {
  own: boolean;
  current: boolean;
}

export function useStructureLock(isSaving: () => boolean): StructureLock {
  const saving = useRef(isSaving);
  useEffect(() => {
    saving.current = isSaving;
  });
  const [lock] = useState<StructureLock>(() => ({
    own: false,
    get current() {
      return this.own || saving.current();
    },
    set current(value: boolean) {
      this.own = value;
    },
  }));
  return lock;
}

/**
 * Spec 10.8 AC10: a move redraws the list at once, and React re-inserts the moved card's node, which takes focus off
 * the pressed button in Chromium and Safari. Call `remember` at the tap; once `order` next changes, the button is
 * focused again if nothing else took focus and it can still take it (not when it became disabled at an edge).
 */
export function useKeepMoveFocus(order: unknown): { remember: () => void; forget: () => void } {
  const pressed = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const button = pressed.current;
    pressed.current = null;
    if (!button || !button.isConnected || button.matches(":disabled")) return;
    const focused = document.activeElement;
    if (focused === null || focused === document.body) button.focus({ preventScroll: true });
  }, [order]);
  const remember = useCallback(() => {
    const focused = document.activeElement;
    pressed.current = focused instanceof HTMLElement && focused !== document.body ? focused : null;
  }, []);
  /** The tap redrew nothing (offline, refused, turned away): a later change of the list must not focus its button. */
  const forget = useCallback(() => {
    pressed.current = null;
  }, []);
  return useMemo(() => ({ remember, forget }), [remember, forget]);
}
