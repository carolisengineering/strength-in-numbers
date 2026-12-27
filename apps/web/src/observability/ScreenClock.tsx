import { useLocation, useNavigationType } from "react-router";

import { noteLocation } from "./screenShown";

/**
 * Spec 13.2 AC24: starts the screen-shown clock for each new location. It notes during render, first in the signed-in
 * branch, because a child's effects run before its parent's: an effect here would start after the new screen had
 * already drawn. `noteLocation` is idempotent per key, so a re-render changes nothing.
 */
export function ScreenClock(): null {
  const location = useLocation();
  noteLocation(location.key, location.pathname, useNavigationType());
  return null;
}
