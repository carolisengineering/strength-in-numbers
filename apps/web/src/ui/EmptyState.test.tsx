import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";

import { EmptyState } from "./EmptyState";
import styles from "./EmptyState.module.css";

describe("refactor PR 6a — EmptyState", () => {
  it("reads its sentence, then a link to where to go next", () => {
    const { container } = render(
      <MemoryRouter>
        <EmptyState text="No finished workouts yet" to="/app/workouts" linkText="Go to Workouts" />
      </MemoryRouter>,
    );
    expect(screen.getByText("No finished workouts yet").tagName).toBe("P");
    const link = screen.getByRole("link", { name: "Go to Workouts" });
    expect(link).toHaveAttribute("href", "/app/workouts");
    expect(link).toHaveClass(styles.emptyLink!);
    expect(container.firstElementChild).toHaveClass(styles.empty!);
  });
});
