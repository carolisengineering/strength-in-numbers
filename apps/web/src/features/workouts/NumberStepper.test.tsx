import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import fieldStyles from "../../ui/Field.module.css";
import { NumberStepper } from "./NumberStepper";

const noop = () => {};

function renderStepper(error?: string, labelAside?: ReactNode) {
  return render(
    <NumberStepper
      id="w"
      label="Weight"
      unit="lb"
      value="187.5"
      inputMode="decimal"
      error={error}
      labelAside={labelAside}
      decreaseText="−5"
      increaseText="+5"
      decreaseLabel="−5 lb, decrease weight for Bench Press"
      increaseLabel="+5 lb, increase weight for Bench Press"
      canDecrease
      canIncrease
      onChange={noop}
      onDecrease={noop}
      onIncrease={noop}
    />,
  );
}

describe("17.14 AC5 — the frame keeps − number + order and the error after it", () => {
  it("the group's focusable order is decrease, the number, increase", () => {
    renderStepper();
    const group = screen.getByRole("group", { name: "Weight · lb" });
    const focusable = [...group.querySelectorAll<HTMLElement>("button, input")];
    expect(focusable).toEqual([
      screen.getByRole("button", { name: /^−5 lb, decrease/ }),
      screen.getByLabelText("Weight", { selector: "input" }),
      screen.getByRole("button", { name: /^\+5 lb, increase/ }),
    ]);
  });

  it("the buttons keep their step text", () => {
    renderStepper();
    expect(screen.getByRole("button", { name: /^−5 lb/ })).toHaveTextContent("−5");
    expect(screen.getByRole("button", { name: /^\+5 lb/ })).toHaveTextContent("+5");
  });

  it("an error comes after the − number + row in document order, never between the number and its buttons", () => {
    const { container } = renderStepper("Enter a weight.");
    const row = container.querySelector("[data-stepper-row]")!;
    const error = screen.getByText("Enter a weight.");
    expect(row.contains(error)).toBe(false);
    expect(row.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("minor 1127 — one rule for 'has an aside'", () => {
  it.each([
    ["false", false],
    ["an empty string", ""],
  ])("minor 1127: with labelAside %s, the outer group keeps its name and no label line is drawn", (_name, aside) => {
    const { container } = renderStepper(undefined, aside);
    const group = screen.getByRole("group", { name: "Weight · lb" });
    expect(group).toContainElement(screen.getByText("Weight", { selector: "label" }));
    expect(container.querySelector(`.${fieldStyles.labelLine}`)).toBeNull();
  });

  it("Review Focus 5: a real rest slot still moves the group to the row", () => {
    const { container } = renderStepper(undefined, <span>Rest</span>);
    expect(screen.getByRole("group", { name: "Weight · lb" })).toHaveAttribute("data-stepper-row");
    expect(container.querySelector(`.${fieldStyles.labelLine}`)).not.toBeNull();
  });
});
