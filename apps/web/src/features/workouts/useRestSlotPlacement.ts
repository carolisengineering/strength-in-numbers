import { type RefObject, useLayoutEffect, useState } from "react";

import { type RestSlotPlacement, restSlotPlacement } from "./restSlotPlacement";

const px = (value: string) => Number.parseFloat(value);

/**
 * Spec 17.14 AC7: measures the panel's head and says where its rest slot goes (`restSlotPlacement`). Re-measures when
 * the head or the name changes size (a rotation, the Text Size slider), so the slot follows a resize mid-set. Stays
 * "head" where there is no `ResizeObserver` (jsdom), which is today's layout.
 * Spec 17.9 AC16: `measured: false` (the dock) keeps it "head" without measuring, so a rest never changes the dock's
 * label row and the measures' rows never carry it.
 */
export function useRestSlotPlacement(head: RefObject<HTMLElement | null>, name: RefObject<HTMLElement | null>, slot: RefObject<HTMLElement | null>, measured = true): RestSlotPlacement {
  const [placement, setPlacement] = useState<RestSlotPlacement>("head");
  useLayoutEffect(() => {
    if (!measured) return;
    const headEl = head.current;
    const nameEl = name.current;
    if (!headEl || !nameEl || typeof ResizeObserver !== "function") return;
    const measure = () => {
      const slotEl = slot.current;
      if (!slotEl) return;
      const headStyle = getComputedStyle(headEl);
      const slotStyle = getComputedStyle(slotEl);
      const headWidth = headEl.getBoundingClientRect().width - px(headStyle.paddingLeft || "0") - px(headStyle.paddingRight || "0");
      // The reserve only, never the readout's drawn width: a rest starting or ending never moves the slot (AC7,
      // Spec 17.8 AC10). A readout wider than the reserve grows the slot where it sits, as it always has.
      const slotMin = px(slotStyle.minWidth);
      setPlacement(restSlotPlacement({ headWidth, nameMin: px(getComputedStyle(nameEl).flexBasis), slotMin, gap: px(headStyle.columnGap) }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(headEl);
    observer.observe(nameEl);
    return () => observer.disconnect();
  }, [head, name, slot, measured]);
  return measured ? placement : "head";
}
