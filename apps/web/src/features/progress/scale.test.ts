import { describe, expect, it } from "vitest";
import type { ChartPoint } from "./metrics";
import { DEFAULT_VIEW, MARGINS, hitAreas, layoutChart, niceTicks, viewFor, xLabels } from "./scale";
import { withLocale } from "../../test/locale";

const pt = (id: string, localDate: string, y: number): ChartPoint => ({ id, localDate, canonical: y, y });

const checkTicks = (ticks: number[], min: number, max: number, count: number) => {
  expect(ticks.length).toBeGreaterThanOrEqual(2);
  expect(ticks.length).toBeLessThanOrEqual(count + 1);
  expect(ticks[0]).toBeLessThanOrEqual(min);
  expect(ticks.at(-1)).toBeGreaterThanOrEqual(max);
  for (let i = 1; i < ticks.length; i++) expect(ticks[i]).toBeGreaterThan(ticks[i - 1]!);
  for (const t of ticks) {
    expect(Number.isFinite(t)).toBe(true);
    expect(String(t)).not.toMatch(/\.\d*(0000|9999)/); // no float artefacts in the fraction
  }
};

describe("08.1 AC3 — niceTicks", () => {
  it.each([
    ["flat", 100, 100],
    ["single small", 1, 1],
    ["zero", 0, 0],
    ["wide (lb volume)", 0.5, 480_000],
    ["narrow", 101.2, 101.8],
    ["lb series", 231.5, 270.1],
    ["artefact-prone", 0.1, 0.3],
  ])("%s: covers [min, max] on a 1-2-5 step, ≤ count + 1 ticks", (_l, min, max) => {
    checkTicks(niceTicks(min, max, 4), min, max, 4);
  });

  it("known values", () => {
    expect(niceTicks(100, 100, 4)).toEqual([90, 95, 100, 105, 110]);
    expect(niceTicks(231.5, 270.1, 4)).toEqual([220, 240, 260, 280]);
    expect(niceTicks(0.5, 480_000, 4)).toEqual([0, 200_000, 400_000, 600_000]);
    expect(niceTicks(0.1, 0.3, 2)).toEqual([0.1, 0.2, 0.3]);
  });

  it("an all-zero series pads upward only — no negative tick (code review #5)", () => {
    const ticks = niceTicks(0, 0, 4);
    expect(ticks[0]).toBe(0);
    expect(Math.min(...ticks)).toBeGreaterThanOrEqual(0);
    expect(ticks.at(-1)!).toBeGreaterThan(0);
  });

  it("integer mode (reps): step ≥ 1, integers only", () => {
    expect(niceTicks(8, 12, 4, { integer: true })).toEqual([8, 9, 10, 11, 12]);
    for (const t of niceTicks(1, 1, 4, { integer: true })) expect(Number.isInteger(t)).toBe(true);
  });
});

describe("08.1 AC4 — chart geometry", () => {
  it("y is inverted: a larger value sits higher (smaller y)", () => {
    const layout = layoutChart([pt("a", "2026-09-01", 100), pt("b", "2026-09-02", 120)]);
    const [a, b] = layout.points;
    expect(b!.py).toBeLessThan(a!.py);
    expect(layout.ticks[0]!.y).toBeGreaterThan(layout.ticks.at(-1)!.y);
  });

  it("x is real time: a 3-week gap is wider than a 1-day step", () => {
    const layout = layoutChart([pt("a", "2026-09-01", 1), pt("b", "2026-09-02", 1), pt("c", "2026-09-23", 1)]);
    const [a, b, c] = layout.points;
    expect(c!.x - b!.x).toBeGreaterThan((b!.x - a!.x) * 10);
    expect(a!.x).toBe(DEFAULT_VIEW.left);
    expect(c!.x).toBe(DEFAULT_VIEW.width - DEFAULT_VIEW.right);
  });

  it("one point, or all on one date, is centred", () => {
    const centre = DEFAULT_VIEW.left + (DEFAULT_VIEW.width - DEFAULT_VIEW.left - DEFAULT_VIEW.right) / 2;
    expect(layoutChart([pt("a", "2026-09-01", 5)]).points[0]!.x).toBe(centre);
    const same = layoutChart([pt("a", "2026-09-01", 5), pt("b", "2026-09-01", 6)]);
    expect(same.points.map((p) => p.x)).toEqual([centre, centre]);
  });

  describe("hitAreas: one rect per point, tiling the viewBox (final review I2)", () => {
    type Rect = { id: string; x: number; y: number; width: number; height: number };
    const inside = (r: Rect, x: number, y: number) => x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height;
    const strictlyInside = (r: Rect, x: number, y: number) => x > r.x && x < r.x + r.width && y > r.y && y < r.y + r.height;
    const overlap = (a: Rect, b: Rect) =>
      Math.min(a.x + a.width, b.x + b.width) > Math.max(a.x, b.x) && Math.min(a.y + a.height, b.y + b.height) > Math.max(a.y, b.y);

    it("same-date sessions with equal values share their slice side by side — none has zero area (code review #6)", () => {
      const layout = layoutChart([pt("a", "2026-09-01", 5), pt("b", "2026-09-01", 5), pt("c", "2026-09-01", 5), pt("d", "2026-09-01", 7)]);
      const areas = hitAreas(layout);
      for (const a of areas) expect(a.width * a.height).toBeGreaterThan(0);
      for (let i = 0; i < areas.length; i++) for (let j = i + 1; j < areas.length; j++) expect(overlap(areas[i]!, areas[j]!)).toBe(false);
      expect(areas.reduce((s, a) => s + a.width * a.height, 0)).toBeCloseTo(DEFAULT_VIEW.width * DEFAULT_VIEW.height, 6);
      layout.points.forEach((p, i) => expect(areas[i]!.y <= p.py && p.py <= areas[i]!.y + areas[i]!.height).toBe(true));
    });

    it("one point owns the whole viewBox", () => {
      expect(hitAreas(layoutChart([pt("a", "2026-09-01", 1)]))).toEqual([{ id: "a", x: 0, y: 0, width: DEFAULT_VIEW.width, height: DEFAULT_VIEW.height }]);
    });

    it("weekly sessions a year long with near-equal values: each dot lies in its own area only; areas tile the viewBox", () => {
      const start = Date.UTC(2025, 9, 9);
      const weekly = Array.from({ length: 52 }, (_, i) =>
        pt(`w${i}`, new Date(start + i * 7 * 86_400_000).toISOString().slice(0, 10), 100 + (i % 2) * 0.5),
      );
      const layout = layoutChart(weekly);
      const areas = hitAreas(layout);
      expect(areas.map((a) => a.id)).toEqual(weekly.map((p) => p.id));
      layout.points.forEach((p, i) => {
        expect(inside(areas[i]!, p.x, p.py)).toBe(true);
        areas.forEach((a, j) => {
          if (j !== i) expect(strictlyInside(a, p.x, p.py)).toBe(false);
        });
      });
      for (let i = 0; i < areas.length; i++) for (let j = i + 1; j < areas.length; j++) expect(overlap(areas[i]!, areas[j]!)).toBe(false);
      expect(areas.reduce((s, a) => s + a.width * a.height, 0)).toBeCloseTo(DEFAULT_VIEW.width * DEFAULT_VIEW.height, 6);
    });

    it("the boundary between neighbours is their x midpoint", () => {
      const layout = layoutChart([pt("a", "2026-09-01", 1), pt("b", "2026-09-11", 2), pt("c", "2026-10-01", 3)]);
      const [a, b, c] = hitAreas(layout);
      const [pa, pb, pc] = layout.points;
      expect(a!.x).toBe(0);
      expect(a!.x + a!.width).toBeCloseTo((pa!.x + pb!.x) / 2, 9);
      expect(b!.x).toBeCloseTo((pa!.x + pb!.x) / 2, 9);
      expect(b!.x + b!.width).toBeCloseTo((pb!.x + pc!.x) / 2, 9);
      expect(c!.x + c!.width).toBe(DEFAULT_VIEW.width);
      for (const r of [a!, b!, c!]) expect([r.y, r.height]).toEqual([0, DEFAULT_VIEW.height]);
    });

    it("same-date sessions split their column at the y midpoint, higher value on top; other points keep full-width areas", () => {
      const layout = layoutChart([pt("a", "2026-07-01", 100), pt("b", "2026-09-01", 100), pt("c", "2026-09-01", 120)]);
      const [a, b, c] = hitAreas(layout);
      const [, pb, pc] = layout.points;
      const mid = (pb!.py + pc!.py) / 2;
      expect(c!.y).toBe(0);
      expect(c!.y + c!.height).toBeCloseTo(mid, 9);
      expect(b!.y).toBeCloseTo(mid, 9);
      expect(b!.y + b!.height).toBe(DEFAULT_VIEW.height);
      expect([b!.x, b!.width]).toEqual([c!.x, c!.width]);
      // a's area is not shrunk by the same-date pair: ≥ 56 units (44 CSS px at a 288 px chart) wide.
      expect(a!.width).toBeGreaterThanOrEqual(56);
    });
  });

  it("xLabels: month starts inside the span, thinned to ≤ 4", () => {
    const layout = layoutChart([pt("a", "2026-07-08", 1), pt("b", "2026-10-06", 1)]);
    expect(xLabels(layout).map((l) => l.text)).toEqual(["Aug", "Sep", "Oct"]);
    const labels = xLabels(layoutChart([pt("a", "2026-01-15", 1), pt("b", "2026-12-20", 1)]));
    expect(labels.length).toBeLessThanOrEqual(4);
    expect(labels.length).toBeGreaterThanOrEqual(3);
  });

  it("17.13 review focus 5 — a day-month across a year prints the full year", () => {
    // One month start inside the span, so the ends are labeled; a two-digit year would read as a day ("Dec 25").
    expect(xLabels(layoutChart([pt("a", "2025-12-20", 1), pt("b", "2026-01-10", 1)])).map((l) => l.text)).toEqual([
      "Dec 20, 2025",
      "Jan 10, 2026",
    ]);
  });

  it("17.13 final review I1 — end labels anchor inward, so a long one stays inside the chart", () => {
    const ends = xLabels(layoutChart([pt("a", "2025-12-20", 1), pt("b", "2026-01-10", 1)]));
    expect(ends.map((l) => l.anchor)).toEqual(["start", "end"]);
    expect(xLabels(layoutChart([pt("a", "2026-10-06", 1)])).map((l) => l.anchor)).toEqual(["middle"]);
    // A month start near the right edge anchors to its end; one in the middle stays centered.
    const months = xLabels(layoutChart([pt("a", "2025-11-20", 1), pt("b", "2026-02-03", 1)]));
    expect(months.map((l) => [l.text, l.anchor])).toEqual([
      ["Dec 2025", "middle"],
      ["Jan 2026", "middle"],
      ["Feb 2026", "end"],
    ]);
  });

  it("xLabels: fallback to first/last day-month, single date, and year only across a year boundary", () => {
    expect(xLabels(layoutChart([pt("a", "2026-10-06", 1), pt("b", "2026-10-21", 1)])).map((l) => l.text)).toEqual(["Oct 6", "Oct 21"]);
    expect(xLabels(layoutChart([pt("a", "2026-10-06", 1)])).map((l) => l.text)).toEqual(["Oct 6"]);
    expect(xLabels(layoutChart([pt("a", "2025-11-10", 1), pt("b", "2026-02-10", 1)])).map((l) => l.text)).toEqual([
      "Dec 2025",
      "Jan 2026",
      "Feb 2026",
    ]);
  });
});

describe("17.12 AC23 — the chart's view is sized by its width", () => {
  it.each([
    [360, 220],
    [640, 320],
    [600, 300],
    [300, 220],
    [1000, 320],
  ])("viewFor(%i) is %i tall", (width, height) => {
    expect(viewFor(width)).toEqual({ ...MARGINS, width, height });
  });

  it("DEFAULT_VIEW is today's 360 × 220 view", () => {
    expect(DEFAULT_VIEW).toEqual({ width: 360, height: 220, left: 48, right: 16, top: 12, bottom: 28 });
  });

  it("layoutChart, hitAreas and xLabels use the view they are given", () => {
    const view = viewFor(720);
    const layout = layoutChart([pt("a", "2026-09-01", 1), pt("b", "2026-09-23", 2)], { view });
    expect(layout.view).toBe(view);
    expect(layout.points[0]!.x).toBe(48);
    expect(layout.points.at(-1)!.x).toBe(720 - 16);
    const areas = hitAreas(layout);
    expect(areas.at(-1)!.x + areas.at(-1)!.width).toBe(720);
    expect(areas[0]!.height).toBe(view.height);
    // A month start near the right edge of a wide chart has room to stay centered (it anchors "end" at 360).
    const labels = xLabels(layoutChart([pt("a", "2025-11-20", 1), pt("b", "2026-02-03", 1)], { view: viewFor(1200) }));
    expect(labels.at(-1)!.anchor).toBe("middle");
  });

  it("an empty layout still carries its view, and the default is DEFAULT_VIEW", () => {
    expect(layoutChart([], { view: viewFor(500) }).view.width).toBe(500);
    expect(layoutChart([]).view).toBe(DEFAULT_VIEW);
  });
});

describe("minor 533 — month labels never meet", () => {
  // The same estimate xLabels uses: 8 units a character, placed by the anchor.
  const box = (l: { x: number; text: string; anchor: "start" | "middle" | "end" }) => {
    const w = l.text.length * 8;
    const left = l.anchor === "start" ? l.x : l.anchor === "middle" ? l.x - w / 2 : l.x - w;
    return { left, right: left + w };
  };
  const meets = (labels: ReturnType<typeof xLabels>) => labels.some((l, i) => i > 0 && box(labels[i - 1]!).right > box(l).left);

  it("fr-FR, 2025-10-01 to 2026-01-01: no two boxes meet, and the newest month (janv.) stays", () => {
    const labels = withLocale("fr-FR", () => xLabels(layoutChart([pt("a", "2025-10-01", 1), pt("b", "2026-01-01", 1)])));
    expect(meets(labels)).toBe(false);
    expect(labels.at(-1)!.text).toMatch(/^janv/);
  });

  it("final review: an en-US span across New Year on a phone keeps the labels that have room (Oct 2 to Feb 28: four)", () => {
    const labels = xLabels(layoutChart([pt("a", "2025-10-02", 1), pt("b", "2026-02-28", 1)]));
    // Centered labels keep today's thinning: their 8-unit estimate meets, but the real glyphs (about 58 px) fit.
    expect(labels.map((l) => l.text)).toEqual(["Nov 2025", "Dec 2025", "Jan 2026", "Feb 2026"]);
  });

  it("minor 698: a start-anchored first label that meets the next is dropped; the newest stays", () => {
    const labels = withLocale("ru-RU", () => xLabels(layoutChart([pt("a", "2025-11-01", 1), pt("b", "2026-01-15", 1)])));
    expect(meets(labels)).toBe(false);
    expect(labels.map((l) => l.anchor)).not.toContain("start");
    expect(labels.at(-1)!.text).toMatch(/^янв/);
  });

  // minor 1129: the end pair is judged at 7.2 units a character plus a 4-unit gap, so two 15-character dates need 284.
  it("minor 792: two end labels that meet keep only the newest (ru-RU, Dec 20 to Jan 10, 280 wide)", () => {
    const labels = withLocale("ru-RU", () => xLabels(layoutChart([pt("a", "2025-12-20", 1), pt("b", "2026-01-10", 1)], { view: viewFor(280) })));
    expect(labels).toHaveLength(1);
    expect(labels[0]).toMatchObject({ anchor: "end" });
    expect(labels[0]!.text).toMatch(/^10 янв/);
  });

  // Minor 1129: the narrowest chart that keeps both en-US end dates. The margins (48 + 16 = 64), two 12-character
  // dates at the measured 7.2 units a character (24 × 7.2 = 172.8; "Dec 20, 2025" is 85.4 px in Chromium at 14 px),
  // and the 4-unit gap: 240.8, so 241.
  const FIT = 241;
  const crossYear = [pt("a", "2025-12-20", 1), pt("b", "2026-01-10", 1)];

  it("minor 1129: en-US Dec 20, 2025 to Jan 10, 2026 at the narrowest width that fits keeps both", () => {
    const labels = xLabels(layoutChart(crossYear, { view: viewFor(FIT) }));
    expect(labels.map((l) => l.text)).toEqual(["Dec 20, 2025", "Jan 10, 2026"]);
    expect(labels.map((l) => l.anchor)).toEqual(["start", "end"]);
  });

  it("Review Focus 5: one unit narrower, the older one drops", () => {
    expect(xLabels(layoutChart(crossYear, { view: viewFor(FIT - 1) })).map((l) => l.text)).toEqual(["Jan 10, 2026"]);
  });

  // Final review (code review): a full-width glyph is far wider than 7.2. In Chromium at 14 px "2025年12月20日" is 110.0
  // and "2026年1月10日" 101.6 (Korean "2025년 12월 20일" 109.1), so the two need about 280 units together with the margins.
  it("minor 1129, final review: ja-JP Dec 20 to Jan 10 at 260 keeps only the newest (wide glyphs are judged wide)", () => {
    const labels = withLocale("ja-JP", () => xLabels(layoutChart(crossYear, { view: viewFor(260) })));
    expect(labels.map((l) => l.text)).toEqual(["2026年1月10日"]);
  });

  // The wide estimate: 8 × 7.2 + 3 × 18 = 111.6 and 7 × 7.2 + 3 × 18 = 104.4, so 284 with the margins and gap; 285
  // stays clear of float noise at the threshold.
  it("minor 1129, final review: ja-JP keeps both once the wide estimate fits (285)", () => {
    const labels = withLocale("ja-JP", () => xLabels(layoutChart(crossYear, { view: viewFor(285) })));
    expect(labels.map((l) => l.text)).toEqual(["2025年12月20日", "2026年1月10日"]);
  });

  it("Review Focus 5: en-US labels that don't touch are all kept", () => {
    expect(xLabels(layoutChart([pt("a", "2026-07-08", 1), pt("b", "2026-10-06", 1)])).map((l) => l.text)).toEqual(["Aug", "Sep", "Oct"]);
    const year = xLabels(layoutChart([pt("a", "2026-01-15", 1), pt("b", "2026-12-20", 1)]));
    expect(year.length).toBeGreaterThanOrEqual(3);
    expect(meets(year)).toBe(false);
  });
});
