import { useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { Button } from "../../ui/Button";
import { DockEditContext } from "./dockEdit";
import { DOUBLE_TAP_MS, LogActionContext, type LogActionStore, useLogAction } from "./logAction";

/**
 * Spec 17.1 §6.6, D11: the bar's one persistent button. It reads the current panel's action from the `logAction`
 * store, so it is never remounted when current advances and keeps focus (AC29). Busy is `aria-busy` and unavailable is
 * `aria-disabled` (the click is ignored), never `disabled`: a disabled button drops focus. The double-tap window also spans a panel swap: a second tap within
 * 600 ms that would land on a different panel is the same tap.
 */
export type BarAction =
  | { readonly kind: "log" }
  | { readonly kind: "finish"; readonly disabled: boolean; readonly onClick: () => void }
  | { readonly kind: "add"; readonly disabled: boolean; readonly onClick: () => void };

/**
 * A held key's repeats never press the bar's button, in any mode (minor 429): a keyboard Undo moves focus here
 * mid-press, and the log of a last planned set turns this same element into Finish workout, so Enter's auto-repeat
 * would re-log a set it just undid or open the Finish dialog. Cancelling the repeated keydown stops the click it would
 * make. (Space presses a button on keyup, so its repeats never do.)
 */
function ignoreHeldEnter(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.repeat && event.key === "Enter") event.preventDefault();
}

/** One `Button` in every mode, so the element (and its focus) survives the switch to Finish after the last planned set. */
export function LogBarButton({ action: mode }: { action: BarAction }) {
  const store = useContext(LogActionContext);
  const action = useLogAction(store);
  // Spec 17.9 AC9: the last tap lives in the screen's store when there is one, so a remount of this button (the dock's
  // mode changing mid-log) keeps the window; the button's own record stands in where no screen provides a store.
  const [own] = useState<Pick<LogActionStore, "lastTap">>(() => ({ lastTap: null }));
  const last = store ?? own;
  // The window covers only the advance this button's own tap caused: any other input in between (a row tapped, the
  // picker, a key in a field) is a deliberate next step, so the next tap logs however soon it comes.
  useEffect(() => {
    const reset = (event: Event) => {
      if (!(event.target instanceof Element) || event.target.closest("[data-log-bar]") === null) last.lastTap = null;
    };
    document.addEventListener("pointerdown", reset, true);
    document.addEventListener("keydown", reset, true);
    return () => {
      document.removeEventListener("pointerdown", reset, true);
      document.removeEventListener("keydown", reset, true);
    };
  }, [last]);

  // Spec 17.9 design call 7: after the dock's edit saves or deletes, focus lands here, even when the bar was just
  // redrawn (a delete's confirm stood in its place).
  const dockEdit = useContext(DockEditContext);
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (dockEdit?.takeBarFocus()) ref.current?.focus();
  });

  if (mode.kind !== "log") {
    // Review minor: a Log or Save that turns this button into Finish workout (the last planned set) keeps the window, so
    // a double tap's second tap doesn't open the Finish dialog; `data-log-bar` keeps the capture listener from clearing it.
    const onModeClick = () => {
      if (last.lastTap !== null && Date.now() - last.lastTap.at < DOUBLE_TAP_MS) return;
      mode.onClick();
    };
    return (
      <Button block ref={ref} data-log-bar="" aria-disabled={mode.disabled || undefined} onClick={mode.disabled ? undefined : onModeClick} onKeyDown={ignoreHeldEnter}>
        {mode.kind === "finish" ? "Finish workout" : "Add exercise"}
      </Button>
    );
  }

  const inert = action === null || action.disabled;
  function onClick() {
    if (action === null || action.disabled) return;
    const now = Date.now();
    const previous = last.lastTap;
    if (previous !== null && previous.owner !== action.owner && now - previous.at < DOUBLE_TAP_MS) return;
    last.lastTap = { at: now, owner: action.owner };
    action.run();
  }

  return (
    <Button
      block
      ref={ref}
      data-log-bar=""
      aria-disabled={inert || undefined}
      aria-label={action?.ariaLabel}
      aria-busy={action?.busy || undefined}
      onClick={onClick}
      onKeyDown={ignoreHeldEnter}
    >
      {action?.label ?? "Log set"}
    </Button>
  );
}
