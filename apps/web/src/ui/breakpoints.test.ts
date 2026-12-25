import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { filesUnder, stripCssComments } from "../test/sourceScan";
import { resetDesktop } from "../test/desktop";
import { DESKTOP_QUERY, useIsDesktop } from "./breakpoints";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const rel = (path: string) => relative(SRC, path).split("\\").join("/");
const tokensCss = stripCssComments(readFileSync(join(SRC, "ui/tokens.css"), "utf8"));

/** Every non-test CSS, TS and TSX file under `src` (the test helpers included: none sets a breakpoint). */
const sources = filesUnder(SRC, /\.(css|ts|tsx)$/)
  .filter((path) => !/\.test\.tsx?$/.test(path))
  .map((path) => ({ path: rel(path), text: stripCssComments(readFileSync(path, "utf8")) }));

/** The two widths a media condition may name (`--bp-tablet`, `--bp-desktop`). */
const ALLOWED = ["48rem", "64rem"];

/**
 * Spec 17.14 AC11: the large-text containers and the one width each may name. A custom property can't be read in a
 * container condition, so the literal is pinned here (and in the screens harness's CONTAINER_REM). Spec 17.9's `row-box`
 * (the dock's row box, NumberStepper.module.css) is the one not in CONTAINER_REM: the harness's dock rules check it.
 */
const CONTAINER_THRESHOLDS: Record<string, string> = { stepper: "13.5rem", panel: "13rem", "editor-card": "14rem", "row-box": "12rem" };

/**
 * Spec 17.9 AC21: the one other width a container may name. The dock's edit draws Cancel, Warm-up and More on one row
 * once the panel holds the three at their own widths (SetFields.module.css `.threeActions`); the harness's `editHeightViolations`
 * checks it, not CONTAINER_REM, whose panel rule is the stacked layout's 13rem.
 */
const EXTRA_CONTAINER_WIDTHS: Record<string, string> = { panel: "20rem" };

interface Condition {
  condition: string;
  width: string;
  /** Only for an `@container` prelude: the container it names, or null when it names none. */
  container?: string | null;
}

/**
 * Each width condition in a file: `(min-width: …)` / `(max-width: …)` anywhere in TypeScript; in a stylesheet, only
 * inside an `@media` or `@container` prelude (minor 785: `@supports (width: stretch)` and declarations aren't
 * conditions), where the range forms are read too, one entry per width they name: `(width >= …)` (minor 648),
 * `(… <= width)` and `(… <= width < …)` (minor 755). TypeScript reads only the first form, so a parameter such as
 * `viewFor(width: number)` is never taken for a condition; a range inside a `matchMedia` string isn't read either.
 */
function conditionsIn(path: string, text: string): Condition[] {
  if (!path.endsWith(".css")) {
    return [...text.matchAll(/\((?:min|max)-width\s*:\s*([^)]+)\)/g)].map((m) => ({ condition: m[0], width: m[1]?.trim() ?? "" }));
  }
  const preludes = [...text.matchAll(/@(media|container)\b([^{;]*)/g)].map((m) => ({
    // Spec 17.14 AC11: `@container stepper (…)` names its container; `@container (…)` names none.
    ...(m[1] === "container" ? { container: /^\s*([A-Za-z_][\w-]*)\s*\(/.exec(m[2]!)?.[1] ?? null } : {}),
    prelude: m[2]!,
  }));
  // `width` on its own, never inside a custom property's name (`var(--focus-ring-width)`), or the min/max form.
  return preludes.flatMap(({ prelude, ...named }) =>
    [...prelude.matchAll(/\(([^()]*(?:(?<![-\w])width(?![-\w])|\b(?:min|max)-width\s*:)[^()]*)\)/g)].flatMap((m) => {
      const inner = m[1]!;
      const minMax = /^\s*(?:min|max)-width\s*:\s*(.+)$/.exec(inner);
      if (minMax) return [{ condition: m[0], width: minMax[1]!.trim(), ...named }];
      return inner
        .split(/[<>]=?|=/)
        .map((operand) => operand.trim())
        .filter((operand) => operand !== "" && operand !== "width")
        .map((width) => ({ condition: m[0], width, ...named }));
    }),
  );
}

/** A media condition must name a site breakpoint; a container condition its container's own threshold (Spec 17.14 AC11). */
function offense({ condition, width, container }: Condition): string | null {
  if (container === undefined) return ALLOWED.includes(width) ? null : condition;
  if (container === null) return `unnamed @container ${condition}`;
  const threshold = CONTAINER_THRESHOLDS[container];
  if (threshold === undefined) return `unknown container ${container} ${condition}`;
  if (width === threshold || width === EXTRA_CONTAINER_WIDTHS[container]) return null;
  return `${container} ${condition} (its threshold is ${threshold})`;
}

describe("17.12 AC1 — breakpoints are tokens, and every media condition uses one of them", () => {
  it("tokens.css declares the layout tokens with their exact values", () => {
    const css = tokensCss;
    expect(css).toMatch(/--bp-tablet:\s*48rem;/);
    expect(css).toMatch(/--bp-desktop:\s*64rem;/);
    expect(css).toMatch(/--sidebar-width:\s*15rem;/);
    expect(css).toMatch(/--pane-list-width:\s*20rem;/);
    expect(css).toMatch(/--content-max-wide:\s*80rem;/);
  });

  it("DESKTOP_QUERY is the desktop breakpoint's min-width", () => {
    const desktop = /--bp-desktop:\s*([^;]+);/.exec(tokensCss)?.[1]?.trim();
    expect(DESKTOP_QUERY).toBe(`(min-width: ${desktop})`);
  });

  it("no (min-width) / (max-width) condition in src names another width", () => {
    const offenders: string[] = [];
    let conditions = 0;
    for (const { path, text } of sources) {
      for (const found of conditionsIn(path, text)) {
        conditions += 1;
        const offender = offense(found);
        if (offender) offenders.push(`${path}: ${offender}`);
      }
    }
    // The scan reads something: the shell's and the front door's 48rem conditions at least.
    expect(conditions).toBeGreaterThanOrEqual(2);
    expect(offenders).toEqual([]);
  });

  it("minor 648: a range condition in a stylesheet is read; a TypeScript parameter named width is not", () => {
    expect(conditionsIn("x.module.css", "@media (width >= 50rem) {")).toEqual([{ condition: "(width >= 50rem)", width: "50rem" }]);
    expect(conditionsIn("scale.ts", "export function viewFor(width: number) {")).toEqual([]);
  });

  it("minor 755: a reversed and a two-sided range in a stylesheet are read", () => {
    expect(conditionsIn("x.module.css", "@media (50rem <= width) {")).toEqual([{ condition: "(50rem <= width)", width: "50rem" }]);
    expect(conditionsIn("x.module.css", "@media (48rem <= width < 64rem) {")).toEqual([
      { condition: "(48rem <= width < 64rem)", width: "48rem" },
      { condition: "(48rem <= width < 64rem)", width: "64rem" },
    ]);
    expect(conditionsIn("x.module.css", "outline: var(--focus-ring-width) solid; max-width: var(--pane-list-width);")).toEqual([]);
  });

  it("minor 785: only @media and @container preludes are read", () => {
    expect(conditionsIn("x.module.css", "@supports (width: stretch) { .a { width: stretch; } }")).toEqual([]);
    expect(conditionsIn("x.module.css", "@container pane (min-width: 30rem) {")).toEqual([{ condition: "(min-width: 30rem)", width: "30rem", container: "pane" }]);
    expect(conditionsIn("x.module.css", ".a { max-width: calc(100% - (2 * var(--space-4))); }")).toEqual([]);
  });
});

describe("17.14 AC11 — a container query names its container and that container's threshold", () => {
  const offenses = (css: string) => conditionsIn("x.module.css", css).map(offense);

  it("a named container at its own threshold is fine", () => {
    expect(offenses("@container stepper (width < 13.5rem) {")).toEqual([null]);
    expect(offenses("@container panel (width < 13rem) {")).toEqual([null]);
    expect(offenses("@container panel (width >= 20rem) {")).toEqual([null]);
    expect(offenses("@container stepper (width >= 20rem) {")).toEqual(["stepper (width >= 20rem) (its threshold is 13.5rem)"]);
    expect(offenses("@container editor-card (width < 14rem) {")).toEqual([null]);
  });

  it("a named container at another width is an offender", () => {
    expect(offenses("@container stepper (width < 14rem) {")).toEqual(["stepper (width < 14rem) (its threshold is 13.5rem)"]);
  });

  it("an unnamed @container is an offender", () => {
    expect(offenses("@container (width < 13.5rem) {")).toEqual(["unnamed @container (width < 13.5rem)"]);
  });

  it("an unknown container is an offender", () => {
    expect(offenses("@container pane (min-width: 30rem) {")).toEqual(["unknown container pane (min-width: 30rem)"]);
  });

  it("a media condition still names a site breakpoint", () => {
    expect(offenses("@media (min-width: 64rem) {")).toEqual([null]);
    expect(offenses("@media (min-width: 13.5rem) {")).toEqual(["(min-width: 13.5rem)"]);
  });

  it.each(Object.keys(CONTAINER_THRESHOLDS))("the %s container is declared and queried in src", (name) => {
    const css = sources.filter(({ path }) => path.endsWith(".css"));
    const declared = css.some(({ text }) => new RegExp(`container:\\s*${name}\\s*/\\s*inline-size`).test(text));
    const queried = css.some(({ path, text }) => conditionsIn(path, text).some((c) => c.container === name));
    expect({ declared, queried }).toEqual({ declared: true, queried: true });
  });
});

describe("minor 1280 — resetDesktop forgets the kept desktop list", () => {
  it("minor 1280: a re-mocked matchMedia is read again after resetDesktop", () => {
    const matchMedia = vi.fn((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
    vi.stubGlobal("matchMedia", matchMedia);
    try {
      const first = renderHook(() => useIsDesktop());
      expect(first.result.current).toBe(false);
      first.unmount();

      matchMedia.mockImplementation((query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
      resetDesktop();

      const second = renderHook(() => useIsDesktop());
      expect(second.result.current).toBe(true);
      second.unmount();
    } finally {
      vi.unstubAllGlobals();
      resetDesktop();
    }
  });
});
