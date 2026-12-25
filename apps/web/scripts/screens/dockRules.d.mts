type Missing = { missing: string };
type Rect = { left: number; top: number; right: number; bottom: number };

export const DOCK_LIST_MIN_PX: number;
export const COMPACT_ROW_PX: number;
export const TARGET_MIN_PX: number;
export const NAME_MIN_PX: number;

export function slotViolations(m: Missing | { mainBottom: number; dockTop: number; dockBottom: number; navTop: number | null }, where: string): string[];
export function focusViolations(items: { name: string; top: number; bottom: number }[], mainRect: { top: number; bottom: number }): string[];
export function heightViolations(m: Missing | { dockHeight: number; listHeight: number }, limits?: { maxDock?: number }): string[];
export function editHeightViolations(m: { newSetHeight: number | null; editHeight: number | null }): string[];
export function compactViolations(
  m:
    | Missing
    | {
        form: string;
        labelLineHeight: number;
        lineHeight: number;
        restSlotHeight: number;
        rowHeights: number[];
        targetSizes: { width: number; height: number }[];
        nameWidth: number;
        dockScrollWidth: number;
        panelScrollWidth: number;
        panelClientWidth: number;
        dockClientWidth: number;
        dockRight: number;
        rightmost: number;
        emptyStatusHeight?: number;
      },
): string[];
export function keyboardDockViolations(
  m:
    | Missing
    | {
        dockBottom: number;
        frameBottom: number;
        dockHeight: number;
        frameHeight: number;
        dockScrolls: boolean;
        contentTaller: boolean;
        focused: { top: number; bottom: number; viewTop: number; viewBottom: number };
      },
  options?: { mustScroll?: boolean },
): string[];
export function restLabelViolations(before: Missing | { labelHeight: number }, after: Missing | { labelHeight: number }): string[];
export function fallbackViolations(
  m: Missing | { slotChildren: number; panelInCard: boolean; docScrollWidth: number; docClientWidth: number; mainScrollWidth: number; mainClientWidth: number },
  where: string,
): string[];
export function rowBoxViolations(
  boxes: { caption: string; inputScrollWidth: number; inputClientWidth: number; content: Rect; captionRect: Rect; unitRect: Rect | null }[],
  where: string,
): string[];
export function panelFitViolations(m: Missing | { panelScrollHeight: number; panelClientHeight: number }, where: string): string[];
export function fitViolations(m: Missing | { logTop: number; logBottom: number; slotTop: number; slotBottom: number }, where: string): string[];
