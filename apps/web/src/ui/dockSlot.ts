import { createContext, useContext } from "react";

/**
 * Spec 17.9 D1, AC3: the app shell's dock slot, between `<main>` and the bottom nav (beside the rail at desktop widths,
 * under `<main>`). The shell provides the element once it has mounted; a screen that docks portals into it. Outside the
 * shell (most tests, the edit screen's own harness) there is no slot, and a screen draws its panel inline.
 */
export const DockSlotContext = createContext<HTMLElement | null>(null);

export function useDockSlot(): HTMLElement | null {
  return useContext(DockSlotContext);
}
