import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { describe, expect, it, vi } from "vitest";

import { cssRuleBody, stripCssComments } from "../test/sourceScan";
import { LinkRow } from "./LinkRow";
import styles from "./LinkRow.module.css";
import selection from "./selectedRow.module.css";

function ShowState() {
  const { state } = useLocation() as { state: { from?: string } | null };
  return <p>landed {state?.from ?? "none"}</p>;
}

const renderRow = (
  selected: boolean,
  extra: { state?: unknown; ref?: React.Ref<HTMLAnchorElement>; onClick?: React.MouseEventHandler<HTMLAnchorElement> } = {},
) =>
  render(
    <MemoryRouter initialEntries={["/list"]}>
      <Routes>
        <Route
          path="/list"
          element={
            <LinkRow to="/detail" selected={selected} state={extra.state} ref={extra.ref} onClick={extra.onClick}>
              <span data-row-title="">Bench press</span>
            </LinkRow>
          }
        />
        <Route path="/detail" element={<ShowState />} />
      </Routes>
    </MemoryRouter>,
  );

describe("refactor PR 6a — LinkRow", () => {
  it("an unselected row has the row class, no selected class and no aria-current", () => {
    renderRow(false);
    const link = screen.getByRole("link", { name: "Bench press" });
    expect(link).toHaveClass(styles.row!);
    expect(link).not.toHaveClass(selection.selected!);
    expect(link).not.toHaveAttribute("aria-current");
    expect(link).toHaveAttribute("href", "/detail");
  });

  it("a selected row has both classes and aria-current=page", () => {
    renderRow(true);
    const link = screen.getByRole("link", { name: "Bench press" });
    expect(link).toHaveClass(styles.row!, selection.selected!);
    expect(link).toHaveAttribute("aria-current", "page");
  });

  it("forwards its ref to the anchor", () => {
    const ref = createRef<HTMLAnchorElement>();
    renderRow(false, { ref });
    expect(ref.current).toBeInstanceOf(HTMLAnchorElement);
    expect(ref.current).toBe(screen.getByRole("link", { name: "Bench press" }));
  });

  it("passes its router state through to the page it opens", async () => {
    renderRow(false, { state: { from: "records" } });
    await userEvent.click(screen.getByRole("link", { name: "Bench press" }));
    expect(screen.getByText("landed records")).toBeInTheDocument();
  });

  it("minor 664: a plain click calls onClick, and its preventDefault keeps the page", async () => {
    const onClick = vi.fn((event: React.MouseEvent<HTMLAnchorElement>) => event.preventDefault());
    renderRow(false, { onClick });
    await userEvent.click(screen.getByRole("link", { name: "Bench press" }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("landed none")).not.toBeInTheDocument();
  });
});

/**
 * Minor 1281: whether a stylesheet hides or replaces reset.css's focus ring: an outline (or its style or width) turned
 * off, a transparent outline, or a `:focus-visible` rule of its own.
 */
function hidesOutline(css: string): boolean {
  const off = /\boutline(?:-style|-width)?\s*:\s*(?:none|0(?:px|rem|em)?)\s*[;}]/;
  const transparent = /\boutline(?:-color)?\s*:[^;}]*\btransparent\b/;
  return off.test(css) || transparent.test(css) || /:focus-visible\b/.test(css);
}

describe("minor 1281 — LinkRow keeps the focus ring", () => {
  it("minor 1281: the row keeps reset.css's focus ring", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const reset = stripCssComments(readFileSync(join(here, "reset.css"), "utf8"));
    const row = stripCssComments(readFileSync(join(here, "LinkRow.module.css"), "utf8"));
    expect(cssRuleBody(reset, ":focus-visible")).toMatch(/outline:\s*var\(--focus-ring-width\)/);
    expect(hidesOutline(row)).toBe(false);
    // The selected row (selectedRow.module.css) is also drawn on a LinkRow, so it must not hide the ring either.
    expect(hidesOutline(stripCssComments(readFileSync(join(here, "selectedRow.module.css"), "utf8")))).toBe(false);
  });

  it("minor 1281, final review: the check reads every way of hiding the ring", () => {
    for (const css of [
      ".row { outline: none; }",
      ".row { outline: 0; }",
      ".row { outline: 0px; }",
      ".row { outline-style: none; }",
      ".row { outline-width: 0; }",
      ".row { outline-color: transparent; }",
      ".row { outline: 2px solid transparent; }",
      ".row:focus-visible { outline: var(--focus-ring-width) solid red; }",
    ]) {
      expect(hidesOutline(css), css).toBe(true);
    }
    expect(hidesOutline(".row { text-decoration: none; outline-offset: 2px; }")).toBe(false);
  });
});
