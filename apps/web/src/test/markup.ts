/**
 * The markup of `element` with everything that is not structure removed, for the "renders exactly as
 * before" comparisons (Spec 10.3 AC14, AC20, AC24, AC31, AC32): React's `useId` makes `id` and the
 * attributes that reference ids unstable between renders, and the Note action (`data-note-action`,
 * AC32) is the one allowed difference on an active card. `data-variant` is `Button`'s test hook
 * (minor 249), added after these baselines were recorded; it is not structure. Nor are the screens harness's
 * hooks of Spec 17.14 (`HARNESS_HOOKS`).
 */
export function markupOf(element: Element): string {
  const clone = element.cloneNode(true) as Element;
  for (const node of clone.querySelectorAll("[data-note-action]")) node.remove();
  for (const node of [clone, ...clone.querySelectorAll("*")]) {
    for (const attribute of ["id", "for", "aria-labelledby", "aria-describedby", "aria-controls", "data-variant", ...HARNESS_HOOKS]) node.removeAttribute(attribute);
  }
  return clone.outerHTML;
}

/** Spec 17.14: the screens harness's layout hooks, added after the markup baselines were recorded; not structure. */
export const HARNESS_HOOKS = ["data-panel-actions", "data-editor-card", "data-panel-head", "data-panel-name", "data-section-name"] as const;

/** `html` without the harness hooks, for the inline-snapshot baselines that normalize a card's `outerHTML` by hand. */
export function withoutHarnessHooks(html: string): string {
  return HARNESS_HOOKS.reduce((text, hook) => text.replaceAll(new RegExp(` ${hook}="[^"]*"`, "g"), ""), html);
}
