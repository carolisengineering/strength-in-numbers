/**
 * Large text (Spec 17.14 §6.1, AC1–AC4): the root font size follows the iPhone's Text Size slider.
 *
 * iPhone Safari and the Home Screen app keep a page at 16 px whatever the slider says, unless the
 * page opts in with `font: -apple-system-body`. An element styled that way takes the slider's size:
 * measured 2026-11-27/28 on the simulator's Safari (14 / 15 / 17 default / 19 / 21 / 23 px, live,
 * a `ResizeObserver` on the probe firing on each change, `resize` not firing) and on the owner's
 * iPhone in the Home Screen app (17 → 23 px). So a hidden probe is read, and `<html>` gets
 * `max(1, px / 17) × 100%`: today's 16 px at the default step, about 21.6 px at the top. The accessibility sizes
 * stop at 200% (`MAX_ROOT_PERCENT`).
 *
 * Never below 16 px: iPhone Safari zooms the page when a text field under 16 px takes focus, and
 * that zoom turns off `trackKeyboardFrame` (it acts only at scale 1).
 *
 * iPhone only, failing closed: Mac Safari supports the opt-in too, at 13 px, and would shrink the
 * app; iPadOS reports a Mac user agent, so an iPad keeps 16 px (BL-40); Android and desktop
 * browsers already scale the root from their own setting, which this must not override.
 *
 * This is the only code that sets the root font size. It writes through the CSSOM, which the CSP
 * (`style-src 'self'`) allows, as `trackKeyboardFrame` does.
 */

/** `-apple-system-body` at the slider's default step, in px. */
export const SYSTEM_DEFAULT_PX = 17;

/**
 * The top root size, as a percentage: the largest size the harness checks (its 200% zoom pass). The accessibility
 * sizes reach about 53 px (312%), which no layout was checked at, so they stop here (§6.1).
 */
export const MAX_ROOT_PERCENT = 200;

/** The root size for a probe reading, as a percentage: `min(2, max(1, px / 17)) × 100`, two decimals. */
export function rootPercentFor(systemPx: number): number {
  if (!Number.isFinite(systemPx) || systemPx <= 0) return 100;
  const percent = Math.min(MAX_ROOT_PERCENT, Math.max(1, systemPx / SYSTEM_DEFAULT_PX) * 100);
  return Math.round(percent * 100) / 100;
}

export interface TextSizeEnv {
  supports(prop: string, value: string): boolean;
  coarsePointer: boolean;
  userAgent: string;
}

/** True only on an iPhone that has the opt-in: the opt-in, a coarse pointer, and the `iPhone` token. */
export function followsSystemText(env: TextSizeEnv): boolean {
  return env.supports("font", "-apple-system-body") && env.coarsePointer && /\biPhone\b/.test(env.userAgent);
}

function envOf(win: Window): TextSizeEnv | null {
  const css = (win as { CSS?: { supports?: (prop: string, value: string) => boolean } }).CSS;
  const matchMedia = (win as { matchMedia?: (query: string) => MediaQueryList }).matchMedia;
  if (typeof css?.supports !== "function" || typeof matchMedia !== "function") return null;
  const supports = css.supports.bind(css);
  return {
    supports: (prop, value) => {
      try {
        return supports(prop, value);
      } catch {
        return false;
      }
    },
    coarsePointer: Boolean(matchMedia.call(win, "(pointer: coarse)")?.matches),
    userAgent: String(win.navigator?.userAgent ?? ""),
  };
}

const NOTHING = () => {};

/**
 * Starts following the slider (from `bootstrap()`, right after `applyStoredTheme()`). Does nothing
 * unless `followsSystemText`. Returns a stop function: disconnect, remove the probe and the size.
 */
export function startTextSize(win: Window | undefined = typeof window === "undefined" ? undefined : window): () => void {
  if (!win) return NOTHING;
  const env = envOf(win);
  if (!env || !followsSystemText(env)) return NOTHING;

  const doc = win.document;
  const root = doc.documentElement;
  const probe = doc.createElement("span");
  probe.setAttribute("aria-hidden", "true");
  probe.dataset.textSizeProbe = "";
  probe.textContent = "A";
  // Pinned to the top left: at its static place, after #root's 100dvh, its line box would add scroll to every page.
  probe.style.position = "absolute";
  probe.style.top = "0";
  probe.style.left = "0";
  probe.style.visibility = "hidden";
  probe.style.pointerEvents = "none";
  probe.style.font = "-apple-system-body";
  doc.body.append(probe);

  let written = 100;
  const apply = () => {
    const percent = rootPercentFor(Number.parseFloat(win.getComputedStyle(probe).fontSize));
    if (percent === written) return;
    written = percent;
    if (percent === 100) root.style.removeProperty("font-size");
    else root.style.fontSize = `${percent}%`;
  };
  apply();

  const Observer = (win as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
  const observer = typeof Observer === "function" ? new Observer(apply) : null;
  observer?.observe(probe);

  return () => {
    observer?.disconnect();
    probe.remove();
    root.style.removeProperty("font-size");
  };
}

/**
 * Spec 17.9: how much `startTextSize` has scaled the root, as a factor (1 at 100%). A media query's `rem` is the browser's
 * first font size, never the root's, so a height threshold in rem must be multiplied by this to follow Large Text.
 */
export function rootTextScale(root: HTMLElement | undefined = typeof document === "undefined" ? undefined : document.documentElement): number {
  const value = root?.style.fontSize ?? "";
  if (!value.endsWith("%")) return 1;
  const percent = Number.parseFloat(value);
  return Number.isFinite(percent) && percent > 100 ? percent / 100 : 1;
}
