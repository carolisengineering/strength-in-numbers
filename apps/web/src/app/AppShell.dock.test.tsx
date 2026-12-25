import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, renderHook, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ME_QUERY_KEY } from "../features/me/useMe";
import { stubAccountEnv, unstubAccountEnv } from "../test/accountHarness";
import { resetDesktop, setDesktop } from "../test/desktop";
import { cssRuleBody } from "../test/sourceScan";
import { useDockSlot } from "../ui/dockSlot";
import { AppShell } from "./AppShell";

const HERE = dirname(fileURLToPath(import.meta.url));

const ME = {
  id: "018f4e8a-1c2d-4f3a-8b6c-9d0e1f2a3b4c",
  email: "lifter@example.com",
  displayName: "Carol",
  unitPreference: "kg",
  timezone: "Europe/London",
  createdAt: "2026-01-01T00:00:00.000Z",
} as const;

let seen: HTMLElement | null | undefined;

/** A screen that reports the slot it was handed, the way `ActiveSession` will read it. */
function SlotReader() {
  seen = useDockSlot();
  return <p>Screen</p>;
}

function renderShell() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(ME_QUERY_KEY, ME);
  const router = createMemoryRouter([{ path: "/app", element: <AppShell />, children: [{ path: "*", element: <SlotReader /> }] }], {
    initialEntries: ["/app/workouts"],
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const slotEl = () => document.querySelector<HTMLElement>("[data-dock-slot]");
const precedes = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

beforeEach(() => {
  seen = undefined;
  stubAccountEnv();
});
afterEach(() => {
  resetDesktop();
  unstubAccountEnv();
});

describe("17.9 AC3 — the slot", () => {
  it("17.9 AC3: the shell draws one dock slot, after <main> and before the bottom nav", () => {
    renderShell();
    const slot = slotEl();
    expect(slot).not.toBeNull();
    expect(document.querySelectorAll("[data-dock-slot]")).toHaveLength(1);
    expect(slot?.parentElement).toBe(screen.getByTestId("app-shell"));
    expect(precedes(screen.getByRole("main"), slot as HTMLElement)).toBe(true);
    expect(precedes(slot as HTMLElement, screen.getByRole("navigation", { name: "Primary" }))).toBe(true);
  });

  it("17.9 AC3: the slot is not inside <main>, so the list's scroller ends where it starts", () => {
    renderShell();
    expect(screen.getByRole("main").contains(slotEl())).toBe(false);
  });

  it("17.9 AC3: a screen in the shell is handed that element", () => {
    renderShell();
    expect(seen).toBe(slotEl());
  });

  it("17.9 AC3: at desktop widths the slot is still there, after <main>, with the rail before both", () => {
    setDesktop(true);
    renderShell();
    const slot = slotEl() as HTMLElement;
    expect(precedes(screen.getByRole("main"), slot)).toBe(true);
    expect(precedes(screen.getByRole("navigation", { name: "Primary" }), screen.getByRole("main"))).toBe(true);
    expect(seen).toBe(slot);
  });

  it("17.9 AC3: outside the shell there is no slot (minor 1357: undefined, not the shell's not-yet-attached null)", () => {
    const { result } = renderHook(() => useDockSlot());
    expect(result.current).toBeUndefined();
  });
});

describe("17.9 AC3 — an empty slot takes no box", () => {
  const css = readFileSync(join(HERE, "AppShell.module.css"), "utf8");

  it("17.9 AC3: .dock sets no padding, border, height or background of its own (the dock's look is Dock.module.css)", () => {
    const body = cssRuleBody(css, ".dock");
    expect(body).not.toMatch(/\b(padding|border|min-height|height|background)\s*:/);
  });

  it("17.9 AC3: <main> stays in grid row 2 and the slot takes row 3, the nav row 4", () => {
    expect(cssRuleBody(css, ".main")).toMatch(/grid-row:\s*2\b/);
    expect(cssRuleBody(css, ".dock")).toMatch(/grid-row:\s*3\b/);
    expect(cssRuleBody(css, ".nav")).toMatch(/grid-row:\s*4\b/);
    expect(cssRuleBody(css, ".shell")).toMatch(/grid-template-rows:\s*auto minmax\(var\(--dock-list-min\), 1fr\) minmax\(0, auto\) auto;/);
  });
});

// Review (code review): with the keyboard down the dock's row was plain `auto`, so an open More, or errors, could need more
// than the frame had: <main> went to 0 and the nav was pushed off the screen.
describe("17.9 AC6 — the list keeps its minimum; the dock scrolls past it", () => {
  const css = readFileSync(join(HERE, "AppShell.module.css"), "utf8");

  it("17.9 AC6: <main>'s row never goes under --dock-list-min, and the dock's row may shrink (minmax(0, auto)), phone and wide", () => {
    expect(cssRuleBody(css, ".shell")).toMatch(/grid-template-rows:\s*auto minmax\(var\(--dock-list-min\), 1fr\) minmax\(0, auto\) auto;/);
    expect(css).toMatch(/\.shell\[data-layout="wide"\]\s*\{[^}]*grid-template-rows:\s*minmax\(var\(--dock-list-min\), 1fr\) minmax\(0, auto\);/);
  });

  it("17.9 AC6: the dock scrolls inside itself when its row is shorter than it, so the nav stays on the screen", () => {
    expect(cssRuleBody(css, ".dock")).toMatch(/overflow-y:\s*auto/);
  });

  it("minor 1354: the dock keeps a scrollbar gutter, as <main> does, so its width doesn't change when it starts to scroll", () => {
    expect(cssRuleBody(css, ".dock")).toMatch(/scrollbar-gutter:\s*stable/);
  });

  // The final review: with the whole slot scrolling, Log went past the dock's edge after a log in the compact form (the
  // status line appears), with More open, and on an iPhone, whose safe areas the thresholds can't see. The owner chose
  // to pin the bar (option 1, 2026-12-24): the slot and the dock are a column, the panel shrinks and scrolls, the session
  // bar never shrinks, so Log is always wholly in the dock.
  it("17.9 AC6: the slot and the dock are a column; the panel shrinks and scrolls, the session bar never shrinks", () => {
    const slot = cssRuleBody(css, ".dock");
    expect(slot).toMatch(/display:\s*flex/);
    expect(slot).toMatch(/flex-direction:\s*column/);
    const dockCss = readFileSync(join(HERE, "..", "features", "workouts", "Dock.module.css"), "utf8");
    const dock = cssRuleBody(dockCss, ".dock");
    expect(dock).toMatch(/display:\s*flex/);
    expect(dock).toMatch(/flex-direction:\s*column/);
    expect(dock).toMatch(/min-height:\s*0/);
    expect(dock).toMatch(/width:\s*100%/);
    const panel = cssRuleBody(dockCss, ".panel");
    expect(panel).toMatch(/flex:\s*0 1 auto/);
    expect(panel).toMatch(/min-height:\s*0/);
    expect(panel).toMatch(/overflow-y:\s*auto/);
    expect(cssRuleBody(dockCss, ".dock [data-session-bar]")).toMatch(/flex:\s*none/);
  });

  // The code review: the panel is a scroller, so it clips a focus ring past its padding box; the global ring reaches
  // 2 × --focus-ring-width outside a control (reset.css), and the panel's last row (Warm-up and More) sat on its edge.
  it("17.9 AC6: the panel keeps room for a focus ring at its bottom, and the bar gives the same back, so the dock's height holds", () => {
    const dockCss = readFileSync(join(HERE, "..", "features", "workouts", "Dock.module.css"), "utf8");
    const ring = "calc\\(var\\(--focus-ring-width\\) \\* 2\\)";
    const panel = cssRuleBody(dockCss, ".panel");
    expect(panel).toMatch(new RegExp(`padding:\\s*var\\(--dock-pad-block\\) var\\(--dock-pad-inline\\) ${ring};`));
    expect(panel).toMatch(new RegExp(`scroll-padding-block:\\s*${ring};`));
    expect(cssRuleBody(dockCss, ".dock [data-session-bar]")).toMatch(/padding-top:\s*calc\(var\(--space-3\) - var\(--focus-ring-width\) \* 2\);/);
  });

  it("17.9 AC15: with the keyboard up (below 64rem) the minimum is dropped, so the dock may take the frame, as the spec allows", () => {
    const below = /@media not all and \(min-width: 64rem\)\s*\{\s*(?:\/\*[\s\S]*?\*\/\s*)?:global\(:root\[data-keyboard="open"\]\) \.shell\s*\{([^}]*)\}/.exec(css);
    expect(below?.[1]).toMatch(/grid-template-rows:\s*auto minmax\(0, 1fr\) minmax\(0, auto\) auto;/);
  });
});
