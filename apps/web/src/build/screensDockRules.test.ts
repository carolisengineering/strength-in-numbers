import { describe, expect, it } from "vitest";

import {
  compactViolations,
  COMPACT_ROW_PX,
  DOCK_LIST_MIN_PX,
  fallbackViolations,
  focusViolations,
  heightViolations,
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
    rowHeights: [56, 56.4],
    targetSizes: [{ width: 56, height: 56 }],
    nameWidth: 100,
    dockScrollWidth: 320,
    dockClientWidth: 320,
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

  it("an empty status line it couldn't read (undefined) isn't checked", () => {
    expect(compactViolations({ ...good, emptyStatusHeight: undefined })).toEqual([]);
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
  const good = { caption: "Weight", inputScrollWidth: 80, inputClientWidth: 90, captionRight: 120, inputLeft: 124, unitLeft: 220, inputRight: 214 };

  it("passes when the figure fits and the caption and unit stay out of the input's box", () => {
    expect(rowBoxViolations([good], "text-124")).toEqual([]);
  });

  it("a clipped figure, or a caption or unit over the input, is each a violation naming the caption", () => {
    const [clipped] = rowBoxViolations([{ ...good, inputScrollWidth: 95 }], "text-124");
    expect(clipped).toMatch(/Weight/);
    expect(rowBoxViolations([{ ...good, captionRight: 130 }], "text-124")).toHaveLength(1);
    expect(rowBoxViolations([{ ...good, unitLeft: 205 }], "text-124")).toHaveLength(1);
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
