import { afterEach, describe, expect, it, vi } from "vitest";

import { followsSystemText, rootPercentFor, startTextSize, SYSTEM_DEFAULT_PX, type TextSizeEnv } from "./textSize";

const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
// iPadOS Safari asks for the desktop site by default and reports a Mac.
const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
const ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

const html = () => document.documentElement;
const probes = () => document.querySelectorAll("[data-text-size-probe]");

/** The observer the module made, so a test can say "the slider moved". */
let observer: { fire: () => void; disconnected: boolean } | null = null;

class FakeResizeObserver {
  disconnected = false;
  constructor(private readonly callback: () => void) {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    observer = {
      fire: () => self.callback(),
      get disconnected() {
        return self.disconnected;
      },
    };
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {
    this.disconnected = true;
  }
}

interface FakeWindowOptions {
  probePx?: () => number;
  supports?: boolean;
  coarse?: boolean;
  userAgent?: string;
  noCss?: boolean;
  noMatchMedia?: boolean;
  resizeObserver?: boolean;
}

/** A window whose document is jsdom's own, with the browser's answers chosen by the test. */
function fakeWindow(options: FakeWindowOptions = {}): Window {
  const {
    probePx = () => 17,
    supports = true,
    coarse = true,
    userAgent = IPHONE_UA,
    noCss = false,
    noMatchMedia = false,
    resizeObserver = true,
  } = options;
  return {
    document,
    navigator: { userAgent },
    CSS: noCss ? undefined : { supports: () => supports },
    matchMedia: noMatchMedia ? undefined : (query: string) => ({ matches: query === "(pointer: coarse)" && coarse }),
    getComputedStyle: (element: Element) => {
      if (element instanceof HTMLElement && element.dataset.textSizeProbe !== undefined) {
        return { fontSize: `${probePx()}px` } as CSSStyleDeclaration;
      }
      return window.getComputedStyle(element);
    },
    ResizeObserver: resizeObserver ? FakeResizeObserver : undefined,
  } as unknown as Window;
}

let stop: (() => void) | null = null;

afterEach(() => {
  stop?.();
  stop = null;
  observer = null;
  html().style.removeProperty("font-size");
  for (const probe of probes()) probe.remove();
});

describe("17.14 AC1 — the root size keeps the iPhone's proportions and never shrinks", () => {
  it("is 17 px at the slider's default step", () => {
    expect(SYSTEM_DEFAULT_PX).toBe(17);
  });

  it.each([
    [17, 100],
    [14, 100],
    [15, 100],
    [19, 111.76],
    [21, 123.53],
    [23, 135.29],
  ])("%d px gives %d%%", (px, percent) => {
    expect(rootPercentFor(px)).toBe(percent);
  });

  it.each([
    [33, 194.12],
    [34, 200],
    [40, 200],
    [53, 200],
  ])("code review: an accessibility size of %d px stops at the top checked size (%d%%)", (px, percent) => {
    expect(rootPercentFor(px)).toBe(percent);
  });

  it.each([Number.NaN, 0, -3, Number.POSITIVE_INFINITY])("a reading of %d counts as 100%%", (px) => {
    expect(rootPercentFor(px)).toBe(100);
  });

  it("writes the percentage on <html> at the top step", () => {
    stop = startTextSize(fakeWindow({ probePx: () => 23 }));
    expect(html().style.fontSize).toBe("135.29%");
  });

  it("writes nothing at the default step, so the page is today's", () => {
    stop = startTextSize(fakeWindow({ probePx: () => 17 }));
    expect(html().style.fontSize).toBe("");
    expect(html().getAttribute("style") ?? "").not.toContain("font-size");
  });

  it("writes nothing below the default step", () => {
    stop = startTextSize(fakeWindow({ probePx: () => 14 }));
    expect(html().style.fontSize).toBe("");
  });
});

describe("17.14 AC2 — only an iPhone with the opt-in follows the slider", () => {
  const env = (over: Partial<TextSizeEnv>): TextSizeEnv => ({
    supports: () => true,
    coarsePointer: true,
    userAgent: IPHONE_UA,
    ...over,
  });

  it("an iPhone with the opt-in and a coarse pointer follows", () => {
    expect(followsSystemText(env({}))).toBe(true);
  });

  it("asks for the opt-in by its exact name", () => {
    const supports = vi.fn(() => true);
    followsSystemText(env({ supports }));
    expect(supports).toHaveBeenCalledWith("font", "-apple-system-body");
  });

  it.each([
    ["Mac Safari (a fine pointer)", { userAgent: MAC_UA, coarsePointer: false }],
    ["iPad Safari (a Mac user agent, a coarse pointer)", { userAgent: MAC_UA, coarsePointer: true }],
    ["Android Chrome", { userAgent: ANDROID_UA }],
    ["an iPhone without the opt-in", { supports: () => false }],
    ["an iPhone with a fine pointer", { coarsePointer: false }],
  ])("%s does not", (_name, over) => {
    expect(followsSystemText(env(over))).toBe(false);
  });

  it.each([
    ["Mac Safari", { userAgent: MAC_UA, coarse: false }],
    ["iPad Safari", { userAgent: MAC_UA, coarse: true }],
    ["Android Chrome", { userAgent: ANDROID_UA }],
    ["a browser without the opt-in", { supports: false }],
    ["a browser without CSS.supports", { noCss: true }],
    ["a browser without matchMedia", { noMatchMedia: true }],
  ])("%s gets no probe and no inline size, even at 23 px", (_name, over) => {
    stop = startTextSize(fakeWindow({ probePx: () => 23, ...over }));
    expect(html().style.fontSize).toBe("");
    expect(probes()).toHaveLength(0);
  });

  it("the probe is hidden from screen readers and from sight", () => {
    stop = startTextSize(fakeWindow({ probePx: () => 23 }));
    const [probe] = probes() as NodeListOf<HTMLElement>;
    expect(probe?.getAttribute("aria-hidden")).toBe("true");
    expect(probe?.style.visibility).toBe("hidden");
    expect(probe?.style.position).toBe("absolute");
    expect(probe?.style.pointerEvents).toBe("none");
  });

  it("final review: the probe is pinned to the top left, so its line box never adds scroll after #root (100dvh)", () => {
    stop = startTextSize(fakeWindow({ probePx: () => 17 }));
    const [probe] = probes() as NodeListOf<HTMLElement>;
    expect(probe?.style.top).toBe("0px");
    expect(probe?.style.left).toBe("0px");
  });
});

describe("17.14 AC3 — a slider change applies live, once per change", () => {
  it("follows 17 → 23 → 23 → 19, writing only on a change", () => {
    let px = 17;
    stop = startTextSize(fakeWindow({ probePx: () => px }));
    expect(html().style.fontSize).toBe("");

    px = 23;
    observer?.fire();
    expect(html().style.fontSize).toBe("135.29%");

    const setter = vi.spyOn(html().style, "fontSize", "set");
    const remover = vi.spyOn(html().style, "removeProperty");
    px = 23;
    observer?.fire();
    expect(setter).not.toHaveBeenCalled();
    expect(remover).not.toHaveBeenCalled();
    setter.mockRestore();
    remover.mockRestore();

    px = 19;
    observer?.fire();
    expect(html().style.fontSize).toBe("111.76%");

    px = 17;
    observer?.fire();
    expect(html().style.fontSize).toBe("");
  });

  it("applies once where there is no ResizeObserver", () => {
    stop = startTextSize(fakeWindow({ probePx: () => 23, resizeObserver: false }));
    expect(html().style.fontSize).toBe("135.29%");
    expect(observer).toBeNull();
  });

  it("the stop function disconnects, removes the probe and the inline size", () => {
    stop = startTextSize(fakeWindow({ probePx: () => 23 }));
    expect(probes()).toHaveLength(1);
    stop();
    stop = null;
    expect(observer?.disconnected).toBe(true);
    expect(probes()).toHaveLength(0);
    expect(html().style.fontSize).toBe("");
  });

  it("on jsdom's own window (no matchMedia) does nothing", () => {
    stop = startTextSize();
    expect(probes()).toHaveLength(0);
    expect(html().style.fontSize).toBe("");
  });
});
