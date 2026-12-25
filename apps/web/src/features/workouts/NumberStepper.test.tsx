import { cleanup, render, screen, within } from "@testing-library/react";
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

describe("17.9 §5.2 — option B: the caption and the unit inside the row", () => {
  function renderRow(o: { unit?: string; label?: string; error?: string } = {}) {
    const { unit = "lb", label = "Weight", error } = o;
    return render(
      <NumberStepper
        layout="row"
        id="w"
        label={label}
        unit={unit === "" ? undefined : unit}
        value="187.5"
        inputMode="decimal"
        error={error}
        decreaseText="−5"
        increaseText="+5"
        decreaseLabel={`−5, decrease ${label.toLowerCase()} for Bench Press`}
        increaseLabel={`+5, increase ${label.toLowerCase()} for Bench Press`}
        canDecrease
        canIncrease
        onChange={noop}
        onDecrease={noop}
        onIncrease={noop}
      />,
    );
  }
  const box = () => {
    const el = document.querySelector<HTMLElement>("[data-row-box]");
    if (el === null) throw new Error("no row box");
    return el;
  };

  it("17.9 §5.2: the caption is still the input's label, inside the box at its start; the unit is in the box after the input", () => {
    renderRow();
    const input = screen.getByLabelText("Weight", { selector: "input" });
    const caption = document.querySelector<HTMLLabelElement>(`label[for="${input.id}"]`);
    expect(caption).not.toBeNull();
    expect(box().contains(caption)).toBe(true);
    expect(box().contains(input)).toBe(true);
    const unit = within(box()).getByText("lb");
    expect(unit).toHaveAttribute("aria-hidden", "true");
    const order = [caption!, input, unit];
    expect(order.every((el, i) => i === 0 || Boolean(order[i - 1]!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  });

  it("17.9 §5.2: no caption above the row and no unit line under it", () => {
    const { container } = renderRow();
    expect(container.querySelectorAll("label")).toHaveLength(1);
    expect(container.querySelectorAll("[data-stepper-row]")).toHaveLength(1);
    expect(screen.getAllByText("lb")).toHaveLength(1);
  });

  it("17.9 §5.2, #519: with a unit, − Weight + is one group named with the unit; the box sits between the buttons", () => {
    renderRow();
    const group = screen.getByRole("group", { name: "Weight · lb" });
    const focusable = [...group.querySelectorAll<HTMLElement>("button, input")];
    expect(focusable).toEqual([
      screen.getByRole("button", { name: /^−5, decrease/ }),
      screen.getByLabelText("Weight", { selector: "input" }),
      screen.getByRole("button", { name: /^\+5, increase/ }),
    ]);
  });

  it("17.9 §5.2, #519: with no unit (Reps), there is no group and no unit in the box", () => {
    renderRow({ label: "Reps", unit: "" });
    expect(screen.queryByRole("group")).toBeNull();
    expect(box().querySelector("[aria-hidden='true']")).toBeNull();
  });

  it("17.9 §5.2: an error is a line under the row, and the input is described by it", () => {
    renderRow({ error: "Enter a weight" });
    const input = screen.getByLabelText("Weight", { selector: "input" });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Enter a weight");
    expect(alert).toHaveClass(fieldStyles.error!);
    expect(input).toHaveAttribute("aria-describedby", alert.id);
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(box().contains(alert)).toBe(false);
  });

  it("17.9 §5.2: the stacked layout (the default) draws no box", () => {
    renderStepper();
    expect(document.querySelector("[data-row-box]")).toBeNull();
  });
});

describe("minor 1355 — the row layout takes no labelAside or below", () => {
  it("minor 1355: a type error, checked by typecheck (this function is never called)", () => {
    const never = () => (
      // @ts-expect-error minor 1355: the row layout takes no labelAside
      <NumberStepper layout="row" labelAside={<span />} id="x" label="Reps" value="" inputMode="numeric" decreaseText="−1" increaseText="+1" decreaseLabel="−1, decrease reps for X" increaseLabel="+1, increase reps for X" canDecrease canIncrease onChange={() => {}} onDecrease={() => {}} onIncrease={() => {}} />
    );
    expect(typeof never).toBe("function");
  });
});
