import { describe, expect, it } from "vitest";

import {
  compactViolations,
  editHeightViolations,
  COMPACT_ROW_PX,
  DOCK_LIST_MIN_PX,
  fallbackViolations,
  fitViolations,
  focusViolations,
  heightViolations,
  panelFitViolations,
  keyboardDockViolations,
  NAME_MIN_PX,
  restLabelViolations,
  rowBoxViolations,
  slotViolations,
  TARGET_MIN_PX,
} from "../../scripts/screens/dockRules.mjs";

// Spec 17.9's harness criteria (§10: jsdom has no layout, so capture.mjs measures and these rules judge).

describe("17.9 AC3 — the scroller ends at the slot", () => {
  const good = { mainBottom: 476, dockTop: 476.4, dockBottom: 777, navTop: 777 };

  it("passes when <main> ends at the dock's top and the dock ends at the nav", () => {
    expect(slotViolations(good, "01")).toEqual([]);
  });

  it("a gap or an overlap between <main> and the dock is a violation naming both edges", () => {
    const [v] = slotViolations({ ...good, mainBottom: 702, dockTop: 700 }, "01");
    expect(v).toMatch(/702/);
    expect(v).toMatch(/700/);
  });

  it("a dock that runs under the nav is a violation", () => {
    expect(slotViolations({ ...good, dockBottom: 780 }, "01")).toHaveLength(1);
  });

  it("with the nav hidden (navTop null) only the first edge is checked", () => {
    expect(slotViolations({ ...good, dockBottom: 900, navTop: null }, "01k")).toEqual([]);
  });
});

describe("17.9 AC4 — focus stays in the list", () => {
  const main = { top: 68, bottom: 476 };

  it("passes when every focused control is inside <main>", () => {
    expect(focusViolations([{ name: "Options for A", top: 100, bottom: 144 }], main)).toEqual([]);
  });

  it("a control focused under the dock is a violation naming it", () => {
    const [v] = focusViolations([{ name: "Options for B", top: 450, bottom: 494 }], main);
    expect(v).toMatch(/Options for B/);
    expect(v).toMatch(/494/);
  });

  it("no focusable control at all is a violation (a check that found nothing)", () => {
    expect(focusViolations([], main)).toEqual(["no focusable control in the list"]);
  });
});

// The fifth screens run cut Log off at the slot's edge at 390 × 580, and the final review found it cut off after a log
// in the compact form, with More open and on an iPhone's safe areas. The owner pinned the bar (option 1): Log must be
// wholly in the slot on every dock shot.
describe("17.9 AC6, AC7 — Log is wholly in the dock's slot", () => {
  const good = { logTop: 700, logBottom: 756, slotTop: 400, slotBottom: 768 };

  it("passes when Log is inside the slot", () => {
    expect(fitViolations(good, "compact")).toEqual([]);
  });

  it("Log past the slot's bottom or above its top is a violation naming both edges", () => {
    const [v] = fitViolations({ ...good, logBottom: 790 }, "compact");
    expect(v).toMatch(/790px/);
    expect(v).toMatch(/768px/);
    expect(fitViolations({ ...good, logTop: 380 }, "compact")).toHaveLength(1);
  });

  it("a missing dock is a violation", () => {
    expect(fitViolations({ missing: "nothing is docked" }, "compact")).toHaveLength(1);
  });
});

describe("17.9 AC6 — the height budget", () => {
  it(`passes with a list of at least ${DOCK_LIST_MIN_PX} px and the dock under its ceiling`, () => {
    expect(heightViolations({ dockHeight: 410, listHeight: 300 }, { maxDock: 412 })).toEqual([]);
  });

  it("a list of 159 px is a violation naming 159 and 160", () => {
    const [v] = heightViolations({ dockHeight: 410, listHeight: 159 }, { maxDock: 412 });
    expect(v).toMatch(/159/);
    expect(v).toMatch(/160/);
  });

  it("a dock past its ceiling is a violation; with no ceiling only the list is checked", () => {
    expect(heightViolations({ dockHeight: 413, listHeight: 300 }, { maxDock: 412 })).toHaveLength(1);
    expect(heightViolations({ dockHeight: 600, listHeight: 300 }, {})).toEqual([]);
  });
});

describe("17.9 AC7 — the compact form", () => {
  const good = {
    form: "compact",
    labelLineHeight: 24,
    lineHeight: 22,
    restSlotHeight: 0,
    rowHeights: [56, 56.4],
    targetSizes: [{ width: 56, height: 56 }],
    nameWidth: 100,
    dockScrollWidth: 320,
    dockClientWidth: 320,
    panelScrollWidth: 320,
    panelClientWidth: 320,
    dockRight: 320,
    rightmost: 304,
    emptyStatusHeight: 0,
  };

  it("passes for one label line, 56 px rows, 44 px targets, a 96 px name and nothing past the edge", () => {
    expect(compactViolations(good)).toEqual([]);
  });

  it("each limit just past is its own violation", () => {
    expect(compactViolations({ ...good, form: "full" })).toHaveLength(1);
    expect(compactViolations({ ...good, labelLineHeight: 34 })).toHaveLength(1);
    expect(compactViolations({ ...good, rowHeights: [56, COMPACT_ROW_PX + 2] })).toHaveLength(1);
    expect(compactViolations({ ...good, targetSizes: [{ width: TARGET_MIN_PX - 1, height: 56 }] })).toHaveLength(1);
    expect(compactViolations({ ...good, nameWidth: NAME_MIN_PX - 2 })).toHaveLength(1);
    expect(compactViolations({ ...good, dockScrollWidth: 330 })).toHaveLength(1);
    expect(compactViolations({ ...good, rightmost: 322 })).toHaveLength(1);
    expect(compactViolations({ ...good, emptyStatusHeight: 44 })).toHaveLength(1);
  });

  // The code review: the panel is a scroller (the pinned bar), so its own sideways overflow scrolls inside it and the
  // dock's width never grows; the panel's widths are read as well.
  it("a panel that scrolls sideways is a violation", () => {
    const [v] = compactViolations({ ...good, panelScrollWidth: 340 });
    expect(v).toMatch(/340px/);
  });

  // The final review: a renamed hook would leave nothing to check, and the row and target checks would pass silently.
  it("no stepper rows or no targets found is a violation", () => {
    expect(compactViolations({ ...good, rowHeights: [] })).toHaveLength(1);
    expect(compactViolations({ ...good, targetSizes: [] })).toHaveLength(1);
  });

  it("an empty status line it couldn't read (undefined) isn't checked", () => {
    expect(compactViolations({ ...good, emptyStatusHeight: undefined })).toEqual([]);
  });

  // The second screens run: the rest slot keeps the figure's height on the line whether a rest runs or not (17.8 AC10),
  // so a 42 px line holding it is still one line; a line taller than the slot is a second line.
  it("the label line may be as tall as the rest slot on it, and no taller", () => {
    expect(compactViolations({ ...good, labelLineHeight: 42, restSlotHeight: 42 })).toEqual([]);
    expect(compactViolations({ ...good, labelLineHeight: 64, restSlotHeight: 42 })).toHaveLength(1);
  });
});

// The code review: with the bar pinned the dock shrinks to its row and the panel scrolls, so the height and Log checks
// pass however tall the panel is; at a form's threshold, with More closed, the panel itself must not scroll.
describe("17.9 AC6, AC8 — with More closed, the panel fits without scrolling", () => {
  it("passes when the panel's content is no taller than its box", () => {
    expect(panelFitViolations({ panelScrollHeight: 300, panelClientHeight: 300 }, "full")).toEqual([]);
    expect(panelFitViolations({ panelScrollHeight: 301, panelClientHeight: 300 }, "full")).toEqual([]);
  });

  it("a panel taller than its box is a violation naming both heights", () => {
    const [v] = panelFitViolations({ panelScrollHeight: 330, panelClientHeight: 300 }, "full");
    expect(v).toMatch(/330px/);
    expect(v).toMatch(/300px/);
  });

  it("a missing dock is a violation", () => {
    expect(panelFitViolations({ missing: "nothing is docked" }, "full")).toHaveLength(1);
  });
});

describe("17.9 AC15 — keyboard up", () => {
  const good = { dockBottom: 508, frameBottom: 508, dockHeight: 440, frameHeight: 508, dockScrolls: false, contentTaller: false, focused: { top: 200, bottom: 258, viewTop: 68, viewBottom: 508 } };

  it("passes when the dock is the frame's bottom, no taller than it, and the focused field is in view", () => {
    expect(keyboardDockViolations(good)).toEqual([]);
  });

  it("a dock off the frame's bottom, taller than the frame, not scrolling past it, or hiding the field is each a violation", () => {
    expect(keyboardDockViolations({ ...good, dockBottom: 520 })).toHaveLength(1);
    expect(keyboardDockViolations({ ...good, dockHeight: 520 })).toHaveLength(1);
    expect(keyboardDockViolations({ ...good, contentTaller: true, dockScrolls: false })).toHaveLength(1);
    expect(keyboardDockViolations({ ...good, focused: { ...good.focused, bottom: 530 } })).toHaveLength(1);
  });

  it("a dock whose content is taller and that scrolls passes", () => {
    expect(keyboardDockViolations({ ...good, contentTaller: true, dockScrolls: true })).toEqual([]);
  });

  // The final review: the keypad step with More open is there to see the panel taller than its room and scrolling; if
  // More failed to grow it, the step passed checking nothing.
  it("with mustScroll, a panel that isn't taller than its room is a violation", () => {
    expect(keyboardDockViolations({ ...good, contentTaller: false, dockScrolls: true }, { mustScroll: true })).toHaveLength(1);
    expect(keyboardDockViolations({ ...good, contentTaller: true, dockScrolls: true }, { mustScroll: true })).toEqual([]);
  });
});

describe("17.9 AC16 — a rest doesn't move the label", () => {
  it("passes when the label row keeps its height", () => {
    expect(restLabelViolations({ labelHeight: 70 }, { labelHeight: 70.5 })).toEqual([]);
  });

  it("a label that grows when the rest starts is a violation naming both heights", () => {
    const [v] = restLabelViolations({ labelHeight: 70 }, { labelHeight: 94 });
    expect(v).toMatch(/70/);
    expect(v).toMatch(/94/);
  });
});

describe("17.9 AC19 — zoom falls back", () => {
  const good = { slotChildren: 0, panelInCard: true, docScrollWidth: 640, docClientWidth: 640, mainScrollWidth: 640, mainClientWidth: 640 };

  it("passes when nothing is docked, the panel is in the card and nothing scrolls sideways", () => {
    expect(fallbackViolations(good, "640x360")).toEqual([]);
  });

  it("a docked panel, a panel out of its card, or sideways scrolling is each a violation", () => {
    expect(fallbackViolations({ ...good, slotChildren: 1 }, "640x360")).toHaveLength(1);
    expect(fallbackViolations({ ...good, panelInCard: false }, "640x360")).toHaveLength(1);
    expect(fallbackViolations({ ...good, docScrollWidth: 700 }, "640x360")).toHaveLength(1);
    expect(fallbackViolations({ ...good, mainScrollWidth: 660 }, "640x360")).toHaveLength(1);
  });
});

describe("17.9 AC13 — row boxes at Large Text", () => {
  // `content` is the input's content box (its rect less its padding), where the figure is drawn; a caption or unit
  // may sit beside it (one line) or above it (the narrow box), never over it.
  const content = { left: 124, top: 10, right: 214, bottom: 50 };
  const good = { caption: "Weight", inputScrollWidth: 80, inputClientWidth: 90, content, captionRect: { left: 20, top: 10, right: 120, bottom: 50 }, unitRect: { left: 220, top: 10, right: 240, bottom: 50 } };

  it("passes when the figure fits and the caption and unit sit beside its content box", () => {
    expect(rowBoxViolations([good], "text-124")).toEqual([]);
  });

  it("passes when the caption and unit sit above the content box (the narrow box)", () => {
    const narrow = { ...good, content: { left: 12, top: 30, right: 150, bottom: 54 }, captionRect: { left: 12, top: 4, right: 60, bottom: 29 }, unitRect: { left: 130, top: 4, right: 150, bottom: 29 } };
    expect(rowBoxViolations([narrow], "text-124")).toEqual([]);
  });

  it("a clipped figure, or a caption or unit over the content box, is each a violation naming the caption", () => {
    const [clipped] = rowBoxViolations([{ ...good, inputScrollWidth: 95 }], "text-124");
    expect(clipped).toMatch(/Weight/);
    expect(rowBoxViolations([{ ...good, captionRect: { ...good.captionRect, right: 130 } }], "text-124")).toHaveLength(1);
    expect(rowBoxViolations([{ ...good, unitRect: { ...good.unitRect, left: 205 } }], "text-124")).toHaveLength(1);
  });

  it("a box with no unit passes on its caption alone", () => {
    expect(rowBoxViolations([{ ...good, caption: "Reps", unitRect: null }], "text-124")).toEqual([]);
  });

  it("no row box at all is a violation (a check that found nothing)", () => {
    expect(rowBoxViolations([], "text-124")).toHaveLength(1);
  });
});

describe("missing elements are violations", () => {
  const missing = { missing: "no dock slot" };

  it("every rule turns a missing measurement into one violation that says what was missing", () => {
    for (const result of [
      slotViolations(missing, "x"),
      heightViolations(missing, {}),
      compactViolations(missing),
      keyboardDockViolations(missing),
      restLabelViolations(missing, { labelHeight: 1 }),
      restLabelViolations({ labelHeight: 1 }, missing),
      fallbackViolations(missing, "x"),
    ]) {
      expect(result).toHaveLength(1);
      expect(result[0]).toMatch(/no dock slot/);
    }
  });
});

describe("17.9 AC21 — the edit doesn't change the dock's height", () => {
  it("passes when the edit form is as tall as the new set's panel, within 1 px", () => {
    expect(editHeightViolations({ newSetHeight: 300, editHeight: 300.8 })).toEqual([]);
  });

  it("2 px taller is a violation naming both heights", () => {
    const [v] = editHeightViolations({ newSetHeight: 300, editHeight: 302 });
    expect(v).toMatch(/302px/);
    expect(v).toMatch(/300px/);
  });

  it("a missing measure is a violation, never a pass", () => {
    expect(editHeightViolations({ newSetHeight: null, editHeight: 300 })).toHaveLength(1);
  });
});
