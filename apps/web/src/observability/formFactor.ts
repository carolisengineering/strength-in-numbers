import type { FormFactor } from "@sin/core";

import { DESKTOP_QUERY } from "../ui/breakpoints";

/**
 * Spec 13.2 AC25: `desktop` at the 64rem breakpoint and wider, `phone` below it or where the browser has no
 * `matchMedia` (jsdom). Read each time it is asked, so a reading takes the width it arrived at.
 */
export function formFactor(): FormFactor {
  try {
    return typeof window.matchMedia === "function" && window.matchMedia(DESKTOP_QUERY).matches ? "desktop" : "phone";
  } catch {
    return "phone";
  }
}
