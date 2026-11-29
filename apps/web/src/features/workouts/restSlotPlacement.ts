/**
 * Spec 17.14 AC7, §6.3: where the entry panel's one rest slot goes. Beside the exercise name while the name (at its
 * minimum width) and the slot share the head's line, else on the first measure's label line, so large text leaves no
 * blank band under the name. CSS can't move a node to another part of the tree, and two mounted copies would put two
 * `role="timer"`s in jsdom, so `EntryRow` measures (`useRestSlotPlacement`) and renders the slot in one place.
 */
export type RestSlotPlacement = "head" | "measure";

export interface RestSlotMeasures {
  /** The head's content width, px. */
  headWidth: number;
  /** The name's `flex-basis` (`--rest-name-min-width`), px. */
  nameMin: number;
  /** The slot's `min-width` (`--rest-slot-width`), px. */
  slotMin: number;
  /** The head's `column-gap`, px. */
  gap: number;
}

/** "measure" exactly when the head's flex row would wrap: `headWidth < nameMin + gap + slotMin`. Unmeasured: "head". */
export function restSlotPlacement({ headWidth, nameMin, slotMin, gap }: RestSlotMeasures): RestSlotPlacement {
  if (!(headWidth > 0) || ![nameMin, slotMin, gap].every(Number.isFinite)) return "head";
  return headWidth < nameMin + gap + slotMin ? "measure" : "head";
}
