import type { ScreenName } from "@sin/core";
import { useEffect } from "react";
import { useLocation } from "react-router";

import { usePane } from "../ui/paneContext";
import { markReady } from "./screenShown";

/**
 * Spec 13.2 AC24: a screen calls this with `ready` true once its main data is drawn (cached data counts). In the
 * desktop list pane it does nothing: there the detail pane is the screen the lifter moved to.
 */
export function useScreenShown(screen: ScreenName, ready: boolean): void {
  const { key } = useLocation();
  const { slot } = usePane();
  useEffect(() => {
    if (ready && slot !== "list") markReady(key, screen);
  }, [ready, slot, key, screen]);
}
