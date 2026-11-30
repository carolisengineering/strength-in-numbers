import { useState } from "react";
import { fireEvent, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { useKeepMoveFocus, useStructureLock } from "./useStructureLock";

describe("10.8 AC8 — the structure lock reads locked while the regroup queue saves", () => {
  it("current is the screen's own flag or the queue; writing it sets only the own flag", () => {
    let saving = false;
    const { result, rerender } = renderHook(() => useStructureLock(() => saving));
    const lock = result.current;
    expect(lock.current).toBe(false);

    saving = true;
    expect(lock.current).toBe(true);
    expect(lock.own).toBe(false); // a regroup may still start: the queue orders regroups itself

    lock.current = true;
    saving = false;
    expect(lock.current).toBe(true);
    expect(lock.own).toBe(true);
    lock.current = false;
    expect(lock.current).toBe(false);

    rerender();
    expect(result.current).toBe(lock); // one object for the screen's life: the section hooks keep it
  });
});

function Rows({ after = "blur" }: { after?: "blur" | "elsewhere" | "nothing" }) {
  const [order, setOrder] = useState(["a", "b"]);
  const { remember, forget } = useKeepMoveFocus(order);
  return (
    <ul>
      {order.map((id) => (
        <li key={id}>
          <button
            type="button"
            onClick={(event) => {
              remember();
              // What Chromium and Safari do when React re-inserts the row's node: the pressed button loses focus.
              if (after === "nothing") {
                // The tap changed nothing (offline, refused): the screen forgets the button.
                forget();
                return;
              }
              if (after === "blur") event.currentTarget.blur();
              else document.getElementById("elsewhere")!.focus();
              setOrder((o) => [...o].reverse());
            }}
          >
            Move {id}
          </button>
        </li>
      ))}
      <li>
        <button type="button" id="elsewhere" onClick={() => setOrder((o) => [...o].reverse())}>
          Elsewhere
        </button>
      </li>
    </ul>
  );
}

describe("10.8 AC10 — a move that re-inserts the card gives the tapped button its focus back", () => {
  it("the button is focused again once the new order is drawn", async () => {
    const user = userEvent.setup();
    render(<Rows />);
    const button = screen.getByRole("button", { name: "Move a" });
    await user.click(button);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Move b", "Move a", "Elsewhere"]);
    expect(button).toHaveFocus();
  });

  it("focus that went somewhere else is left there", async () => {
    const user = userEvent.setup();
    render(<Rows after="elsewhere" />);
    await user.click(screen.getByRole("button", { name: "Move a" }));
    expect(screen.getByRole("button", { name: "Elsewhere" })).toHaveFocus();
  });
});

describe("10.8 AC10 — a tap that changed nothing leaves no button to refocus (final review M3)", () => {
  it("a later, unrelated change of the list does not pull focus to the old button", async () => {
    const user = userEvent.setup();
    render(<Rows after="nothing" />);
    const button = screen.getByRole("button", { name: "Move a" });
    await user.click(button);
    button.blur();
    // The list changes for another reason (a set syncs) while nothing has focus.
    fireEvent.click(screen.getByRole("button", { name: "Elsewhere" }));
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Move b", "Move a", "Elsewhere"]);
    expect(button).not.toHaveFocus();
  });
});
