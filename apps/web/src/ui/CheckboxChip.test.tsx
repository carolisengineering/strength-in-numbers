import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { CheckboxChip } from "./CheckboxChip";
import styles from "./RadioChip.module.css";

describe("minor 552 — CheckboxChip: a checkbox on RadioChip's chip", () => {
  it("minor 552: a labeled native checkbox; name, checked and onChange reach the input", async () => {
    const onChange = vi.fn();
    render(
      <CheckboxChip name="m" checked={false} onChange={onChange}>
        Chest
      </CheckboxChip>,
    );
    const box = screen.getByRole("checkbox", { name: "Chest" });
    expect(box).toHaveAttribute("name", "m");
    expect(box).not.toBeChecked();
    expect(box.closest("label")!.className).toBe(styles.chip);
    await userEvent.click(box);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("minor 552: a spread that carries type can't make it another input", () => {
    render(
      <CheckboxChip {...({ type: "radio" } as object)} name="g">
        A
      </CheckboxChip>,
    );
    expect(screen.getByLabelText("A")).toHaveAttribute("type", "checkbox");
  });

  it("minor 552: a disabled chip can't be chosen and calls no onChange", async () => {
    const onChange = vi.fn();
    render(
      <CheckboxChip name="m" checked={false} disabled onChange={onChange}>
        Chest
      </CheckboxChip>,
    );
    const box = screen.getByRole("checkbox", { name: "Chest" });
    expect(box).toBeDisabled();
    await userEvent.click(box);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("minor 552: ref reaches the input", () => {
    const ref = createRef<HTMLInputElement>();
    render(
      <CheckboxChip ref={ref} name="m" defaultChecked={false}>
        Chest
      </CheckboxChip>,
    );
    expect(ref.current).toBe(screen.getByRole("checkbox", { name: "Chest" }));
  });
});
