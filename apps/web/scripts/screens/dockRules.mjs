// Spec 17.9's harness rules for the docked set panel, kept pure (no Playwright) so the unit tests can hold them
// (src/build/screensDockRules.test.ts). capture.mjs measures; these say what fails. Each returns a list of
// violations, empty when the measurement passes, and a measurement with `missing` is one violation, so a check
// that found nothing never passes.

/** `--dock-list-min` (10rem): the least the list keeps beside a dock (AC6). */
export const DOCK_LIST_MIN_PX = 160;
/** `--dock-row-height-compact` (3.5rem): a stepper row in the compact form (AC7). */
export const COMPACT_ROW_PX = 56;
/** The smallest tap target (Spec 17.13). */
export const TARGET_MIN_PX = 44;
/** `--dock-name-min-width` (6rem): the compact label keeps this much of the exercise's name (AC7). */
export const NAME_MIN_PX = 96;

/** Two positions are equal within this many px (subpixel layout). */
const SLACK = 1;
const px = (n) => `${Math.round(n)}px`;
const missingOf = (m, what) => (m && m.missing ? [`${what}: ${m.missing}`] : null);

/** AC3: the list's scroller ends where the dock starts, and the dock ends at the nav (unless the nav is hidden). */
export function slotViolations(m, where) {
  const gone = missingOf(m, `${where} slot`);
  if (gone) return gone;
  const out = [];
  if (Math.abs(m.mainBottom - m.dockTop) > SLACK) {
    out.push(`${where}: <main> ends at ${px(m.mainBottom)} but the dock starts at ${px(m.dockTop)}`);
  }
  if (m.navTop !== null && m.dockBottom > m.navTop + SLACK) {
    out.push(`${where}: the dock ends at ${px(m.dockBottom)}, under the nav at ${px(m.navTop)}`);
  }
  return out;
}

/** AC4: each focusable list control, once focused, sits inside the scroller's rectangle. */
export function focusViolations(items, mainRect) {
  if (items.length === 0) return ["no focusable control in the list"];
  return items
    .filter((it) => it.top < mainRect.top - SLACK || it.bottom > mainRect.bottom + SLACK)
    .map((it) => `"${it.name}" focused at ${px(it.top)}–${px(it.bottom)}, outside the list's ${px(mainRect.top)}–${px(mainRect.bottom)}`);
}

/** AC6: the list keeps `DOCK_LIST_MIN_PX`, and the dock stays under its measured ceiling when one is given. */
export function heightViolations(m, { maxDock } = {}) {
  const gone = missingOf(m, "dock height");
  if (gone) return gone;
  const out = [];
  if (m.listHeight < DOCK_LIST_MIN_PX - 0.5) out.push(`the list is ${px(m.listHeight)}, want at least ${DOCK_LIST_MIN_PX}px`);
  if (maxDock !== undefined && m.dockHeight > maxDock) out.push(`the dock is ${px(m.dockHeight)}, over its ${maxDock}px ceiling`);
  return out;
}

/**
 * Spec 17.9 AC21 (design Risks, "the dock's height"): loading a logged set into the dock keeps the dock's height: the
 * edit form is as tall as the new set's panel in the same session, within 1 px. A missing measure is a finding.
 */
export function editHeightViolations({ newSetHeight, editHeight }) {
  if (typeof newSetHeight !== "number" || typeof editHeight !== "number") return ["the edit's height: a panel was not measured"];
  if (Math.abs(editHeight - newSetHeight) <= 1) return [];
  return [`the edit form is ${px(editHeight)} tall, the new set's panel ${px(newSetHeight)}`];
}

/**
 * AC6, AC7: Log is wholly in the dock's slot. The session bar is pinned at the dock's bottom and only the panel scrolls
 * (owner option 1, 2026-12-24), so this holds on every dock shot: after a log, with More open, with the keypad up.
 */
export function fitViolations(m, where) {
  const gone = missingOf(m, `Log in the dock (${where})`);
  if (gone) return gone;
  if (m.logTop >= m.slotTop - SLACK && m.logBottom <= m.slotBottom + SLACK) return [];
  return [`${where}: Log is at ${px(m.logTop)}–${px(m.logBottom)}, outside the dock's slot ${px(m.slotTop)}–${px(m.slotBottom)}`];
}

/**
 * AC6, AC8: at a form's threshold, with More closed, the panel fits without scrolling. The dock shrinks to its row and
 * the panel scrolls past it (the pinned bar), so neither the dock's height nor Log can show a form that doesn't fit.
 */
export function panelFitViolations(m, where) {
  const gone = missingOf(m, `the dock's panel (${where})`);
  if (gone) return gone;
  if (m.panelScrollHeight <= m.panelClientHeight + SLACK) return [];
  return [`${where}: the dock's panel is ${px(m.panelScrollHeight)} tall in a ${px(m.panelClientHeight)} box, so it scrolls with More closed`];
}

/** AC7: the compact form: one label line, 56 px rows, 44 px targets, the name's 96 px, nothing past the dock. */
export function compactViolations(m) {
  const gone = missingOf(m, "compact dock");
  if (gone) return gone;
  const out = [];
  if (m.form !== "compact") out.push(`the dock's form is "${m.form}", want "compact"`);
  // The rest slot keeps the figure's height on the line (17.8 AC10), so the line may be as tall as it.
  const oneLine = Math.max(m.lineHeight * 1.5, m.restSlotHeight + SLACK);
  if (m.labelLineHeight > oneLine) out.push(`the label is ${px(m.labelLineHeight)} tall, more than one ${px(m.lineHeight)} line (the rest slot ${px(m.restSlotHeight)})`);
  if (m.rowHeights.length === 0) out.push("no stepper rows found in the compact dock");
  if (m.targetSizes.length === 0) out.push("no targets found in the compact dock");
  for (const h of m.rowHeights) {
    if (Math.abs(h - COMPACT_ROW_PX) > SLACK) out.push(`a stepper row is ${px(h)}, want ${COMPACT_ROW_PX}px`);
  }
  for (const t of m.targetSizes) {
    if (t.width < TARGET_MIN_PX || t.height < TARGET_MIN_PX) out.push(`a target is ${px(t.width)} × ${px(t.height)}, under ${TARGET_MIN_PX}px`);
  }
  if (m.nameWidth < NAME_MIN_PX - 0.5) out.push(`the name has ${px(m.nameWidth)}, want at least ${NAME_MIN_PX}px`);
  if (m.dockScrollWidth > m.dockClientWidth + SLACK) out.push(`the dock scrolls sideways (${px(m.dockScrollWidth)} in ${px(m.dockClientWidth)})`);
  if (m.panelScrollWidth > m.panelClientWidth + SLACK) out.push(`the dock's panel scrolls sideways (${px(m.panelScrollWidth)} in ${px(m.panelClientWidth)})`);
  if (m.rightmost > m.dockRight + SLACK) out.push(`something ends at ${px(m.rightmost)}, past the dock's right edge at ${px(m.dockRight)}`);
  if (m.emptyStatusHeight !== undefined && m.emptyStatusHeight > 0) out.push(`the empty status line takes ${px(m.emptyStatusHeight)}`);
  return out;
}

/** AC15: with the keyboard up the dock is the frame's bottom, no taller than it, scrolls inside, and keeps focus in view. */
export function keyboardDockViolations(m, { mustScroll = false } = {}) {
  const gone = missingOf(m, "keyboard dock");
  if (gone) return gone;
  const out = [];
  if (mustScroll && !m.contentTaller) out.push("the dock's panel isn't taller than its room, so its scrolling went unchecked");
  if (Math.abs(m.dockBottom - m.frameBottom) > SLACK) out.push(`the dock ends at ${px(m.dockBottom)}, not the frame's bottom at ${px(m.frameBottom)}`);
  if (m.dockHeight > m.frameHeight + SLACK) out.push(`the dock is ${px(m.dockHeight)}, taller than the ${px(m.frameHeight)} frame`);
  if (m.contentTaller && !m.dockScrolls) out.push("the dock's content is taller than the dock, and the dock doesn't scroll");
  const f = m.focused;
  if (f.top < f.viewTop - SLACK || f.bottom > f.viewBottom + SLACK) {
    out.push(`the focused field is at ${px(f.top)}–${px(f.bottom)}, outside the dock's visible ${px(f.viewTop)}–${px(f.viewBottom)}`);
  }
  return out;
}

/** AC16: the label row is the same height with and without a rest. */
export function restLabelViolations(before, after) {
  const gone = missingOf(before, "label before the rest") ?? missingOf(after, "label with the rest");
  if (gone) return gone;
  if (Math.abs(after.labelHeight - before.labelHeight) > SLACK) {
    return [`the label row was ${px(before.labelHeight)} and is ${px(after.labelHeight)} with a rest`];
  }
  return [];
}

/** AC19: at a short zoomed viewport nothing is docked, the panel is in its card, and nothing scrolls sideways. */
export function fallbackViolations(m, where) {
  const gone = missingOf(m, `${where} fallback`);
  if (gone) return gone;
  const out = [];
  if (m.slotChildren !== 0) out.push(`${where}: the dock slot holds ${m.slotChildren} element(s), want none`);
  if (!m.panelInCard) out.push(`${where}: the panel isn't in the current card`);
  if (m.docScrollWidth > m.docClientWidth + SLACK) out.push(`${where}: the page scrolls sideways (${px(m.docScrollWidth)} in ${px(m.docClientWidth)})`);
  if (m.mainScrollWidth > m.mainClientWidth + SLACK) out.push(`${where}: the list scrolls sideways (${px(m.mainScrollWidth)} in ${px(m.mainClientWidth)})`);
  return out;
}

/** Whether two rects overlap by more than `SLACK` on both axes. */
const overlaps = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > SLACK && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > SLACK;

/**
 * AC13 at Large Text: each row box's figure fits its input, and its caption and unit stay off the input's content box
 * (where the figure is drawn): beside it on one line, or above it in the narrow box.
 */
export function rowBoxViolations(boxes, where) {
  if (boxes.length === 0) return [`${where}: no row box in the dock`];
  const out = [];
  for (const b of boxes) {
    if (b.inputScrollWidth > b.inputClientWidth + SLACK) out.push(`${where}: "${b.caption}"'s figure is clipped (${px(b.inputScrollWidth)} in ${px(b.inputClientWidth)})`);
    if (overlaps(b.captionRect, b.content)) out.push(`${where}: "${b.caption}"'s caption is over its figure`);
    if (b.unitRect && overlaps(b.unitRect, b.content)) out.push(`${where}: "${b.caption}"'s unit is over its figure`);
  }
  return out;
}
