import { createContext, useContext } from "react";

import { defaultTabs, type Tabs } from "./tabs";

/**
 * Spec 06.6: the tab seams for one app tree. The app never provides it, so every tree gets `defaultTabs()` (the
 * browser's). A two-tab test (`src/test/twoTabs.tsx`) gives each of its two trees its own, since both share one page.
 */
export const TabsContext = createContext<Tabs | null | undefined>(undefined);

export function useTabs(): Tabs | null {
  const provided = useContext(TabsContext);
  return provided === undefined ? defaultTabs() : provided;
}
