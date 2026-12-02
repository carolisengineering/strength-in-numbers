import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { CheckboxSetting } from "./CheckboxSetting";

describe("refactor PR 7b — CheckboxSetting", () => {
  it("is a checkbox named by its label, described by its hint, inside a label", () => {
    render(<CheckboxSetting label="Keep it on" hint="Applies on this device." checked={false} onChange={() => {}} />);
    const box = screen.getByRole("checkbox", { name: "Keep it on" });
    expect(box).toHaveAccessibleDescription("Applies on this device.");
    expect(box.closest("label")).not.toBeNull();
  });

  it("passes checked and disabled to the input", () => {
    const { rerender } = render(<CheckboxSetting label="Keep it on" hint="Hint." checked onChange={() => {}} />);
    const box = screen.getByRole("checkbox", { name: "Keep it on" });
    expect(box).toBeChecked();
    expect(box).toBeEnabled();
    rerender(<CheckboxSetting label="Keep it on" hint="Hint." checked={false} disabled onChange={() => {}} />);
    expect(box).not.toBeChecked();
    expect(box).toBeDisabled();
  });

  it("calls onChange once per click", async () => {
    const onChange = vi.fn();
    render(<CheckboxSetting label="Keep it on" hint="Hint." checked={false} onChange={onChange} />);
    await userEvent.click(screen.getByRole("checkbox", { name: "Keep it on" }));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("ignores a click while disabled", async () => {
    const onChange = vi.fn();
    render(<CheckboxSetting label="Keep it on" hint="Hint." checked={false} disabled onChange={onChange} />);
    await userEvent.click(screen.getByRole("checkbox", { name: "Keep it on" }));
    expect(onChange).not.toHaveBeenCalled();
  });
});
