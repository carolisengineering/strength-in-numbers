import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";

import { observability } from "../../test/observabilityStub";
import { makeRoutine } from "../../test/workoutFixtures";
import { LOAD_ONE_FAILED, ROUTINE_GONE } from "./messages";
import type { RoutineLookup } from "./queries";
import { RoutineLoader } from "./RoutineLoader";

const ROUTINE = makeRoutine({ name: "Push A" });

function show(lookup: RoutineLookup, statusClassName?: string) {
  const children = vi.fn((routine: { name: string }) => <p>Loaded {routine.name}</p>);
  const view = render(
    <MemoryRouter>
      <RoutineLoader lookup={lookup} title="Routine" {...(statusClassName === undefined ? {} : { statusClassName })}>
        {children}
      </RoutineLoader>
    </MemoryRouter>,
  );
  return { ...view, children };
}

describe("Review Focus 4: RoutineLoader (refactor PR 15)", () => {
  it("pending draws 'Loading routine…' under the title, with the status class when given", () => {
    show({ status: "pending" }, "muted");
    expect(screen.getByRole("heading", { level: 1, name: "Routine" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Loading routine…");
    expect(screen.getByRole("status")).toHaveClass("muted");
  });

  it("pending without a status class draws 'Loading routine…' with no class", () => {
    show({ status: "pending" });
    expect(screen.getByRole("status")).toHaveTextContent("Loading routine…");
    expect(screen.getByRole("status")).not.toHaveAttribute("class");
  });

  it("a 404 draws the gone screen", () => {
    const { children } = show({ status: "not-found" });
    expect(screen.getByText(ROUTINE_GONE)).toBeInTheDocument();
    expect(children).not.toHaveBeenCalled();
  });

  it("another error draws the notice, and Retry retries", async () => {
    const retry = vi.fn();
    const { children } = show({ status: "error", error: new Error("boom"), retry });
    expect(screen.getByText(LOAD_ONE_FAILED)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(children).not.toHaveBeenCalled();
  });

  it("a failed load is reported once, as load-routine", () => {
    const lookup: RoutineLookup = { status: "error", error: new Error("boom"), retry: () => {} };
    const { rerender } = show(lookup);
    rerender(
      <MemoryRouter>
        <RoutineLoader lookup={{ ...lookup }} title="Routine">
          {() => null}
        </RoutineLoader>
      </MemoryRouter>,
    );
    expect(observability.reportError).toHaveBeenCalledTimes(1);
    expect(observability.reportError).toHaveBeenCalledWith(expect.anything(), { source: "routines", op: "load-routine" });
  });

  it("a found routine renders children(routine)", () => {
    const { children } = show({ status: "found", routine: ROUTINE });
    expect(screen.getByText("Loaded Push A")).toBeInTheDocument();
    expect(children).toHaveBeenCalledWith(ROUTINE);
    expect(observability.reportError).not.toHaveBeenCalled();
  });
});
