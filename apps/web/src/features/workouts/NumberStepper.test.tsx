import { cleanup, render, screen } from "@testing-library/react";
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

/** A stepper with no unit (Reps; the result sheet's Rounds and Reps and a carry's Distance take the same path), with the rest slot on its label line or not. */
function repsStepper(labelAside?: ReactNode) {
  return (
    <NumberStepper
      id="r"
      label="Reps"
      value="8"
      inputMode="numeric"
      labelAside={labelAside}
      decreaseText="−1"
      increaseText="+1"
      decreaseLabel="−1, decrease reps for Bench Press"
      increaseLabel="+1, increase reps for Bench Press"
      canDecrease
      canIncrease
      onChange={noop}
      onDecrease={noop}
      onIncrease={noop}
    />
  );
}

describe("#519 — a stepper with no unit is not a group", () => {
  it("#519: with no unit, nothing around Reps is a group, and its label finds one field", () => {
    render(repsStepper());
    expect(screen.queryAllByRole("group")).toHaveLength(0);
    expect(screen.getByLabelText("Reps")).toBeInstanceOf(HTMLInputElement);
  });

  it("#519: with the rest slot on its label line, still no group; Weight keeps its group on the row", () => {
    render(repsStepper(<span>Rest</span>));
    expect(screen.queryAllByRole("group")).toHaveLength(0);
    cleanup();
    renderStepper(undefined, <span>Rest</span>);
    expect(screen.getByRole("group", { name: "Weight · lb" })).toHaveAttribute("data-stepper-row");
  });

  it("#519: the input is the same element when the rest slot comes and goes (minor 814)", () => {
    const { rerender } = render(repsStepper());
    const input = screen.getByLabelText("Reps");
    rerender(repsStepper(<span>Rest</span>));
    expect(screen.getByLabelText("Reps")).toBe(input);
    rerender(repsStepper());
    expect(screen.getByLabelText("Reps")).toBe(input);
  });
});
