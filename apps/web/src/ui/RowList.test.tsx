import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { RowList } from "./RowList";
import styles from "./RowList.module.css";

describe("refactor PR 6a — RowList", () => {
  it("is a list named by its label, with the given id and the list class", () => {
    render(
      <RowList label="Finished workouts" id="list-1">
        <li>One</li>
      </RowList>,
    );
    const list = screen.getByRole("list", { name: "Finished workouts" });
    expect(list).toHaveAttribute("id", "list-1");
    expect(list).toHaveClass(styles.list!);
    expect(list.tagName).toBe("UL");
  });

  it("has no name or id when none is given", () => {
    render(
      <RowList>
        <li>One</li>
      </RowList>,
    );
    const list = screen.getByRole("list");
    expect(list).not.toHaveAttribute("aria-label");
    expect(list).not.toHaveAttribute("id");
  });
});
