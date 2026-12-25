import { createContext, useContext } from "react";

/**
 * Spec 17.9 D1, AC3: the app shell's dock slot, between `<main>` and the bottom nav (beside the rail at desktop widths,
 * under `<main>`). A screen that docks portals into it. Three states (minor 1357):
 * - `undefined`: no shell (most tests, the edit screen's own harness), so a screen draws its panel inline;
 * - `null`: inside the shell, before the slot's element has attached (the shell's first commit), so a screen that
 *   would dock draws neither panel nor bar yet, rather than mounting them inline and moving them a commit later;
 * - the element: the slot.
 */
export const DockSlotContext = createContext<HTMLElement | null | undefined>(undefined);

export function useDockSlot(): HTMLElement | null | undefined {
  return useContext(DockSlotContext);
}
