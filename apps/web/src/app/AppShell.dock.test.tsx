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

  it("17.9 AC3: outside the shell there is no slot", () => {
    const { result } = renderHook(() => useDockSlot());
    expect(result.current).toBeNull();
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
    expect(cssRuleBody(css, ".shell")).toMatch(/grid-template-rows:\s*auto 1fr auto auto\b/);
  });
});
