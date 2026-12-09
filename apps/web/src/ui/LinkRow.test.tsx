import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { describe, expect, it, vi } from "vitest";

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
