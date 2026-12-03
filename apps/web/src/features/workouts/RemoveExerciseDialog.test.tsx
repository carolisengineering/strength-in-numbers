import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { makeSet, makeWorkoutDetail } from "../../test/workoutFixtures";
import { RemoveExerciseDialog } from "./RemoveExerciseDialog";

function benchWithSets(count: number) {
  const sets = Array.from({ length: count }, (_, i) => makeSet({ setNumber: i + 1 }));
  return makeWorkoutDetail({ exercises: [{ modality: "weight_reps", name: "Bench Press", sets }] }).exercises[0]!;
}

describe("refactor 8b — RemoveExerciseDialog", () => {
  it("is closed when there is no exercise to remove", () => {
    render(<RemoveExerciseDialog exercise={null} onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("names the exercise and how many sets go with it", () => {
    render(<RemoveExerciseDialog exercise={benchWithSets(3)} onConfirm={vi.fn()} onCancel={vi.fn()} />);
    const dialog = screen.getByRole("dialog", { name: "Remove Bench Press?" });
    expect(within(dialog).getByText("3 sets will be deleted.")).toBeInTheDocument();
  });

  it("Remove confirms with the exercise; Cancel cancels", async () => {
    const user = userEvent.setup();
    const exercise = benchWithSets(1);
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<RemoveExerciseDialog exercise={exercise} onConfirm={onConfirm} onCancel={onCancel} />);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("1 set will be deleted.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(onConfirm).toHaveBeenCalledWith(exercise);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("marks Remove busy while busy, as ConfirmDialog does", () => {
    const { rerender } = render(<RemoveExerciseDialog exercise={benchWithSets(2)} busy onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Remove" })).toHaveAttribute("aria-busy", "true");
    rerender(<RemoveExerciseDialog exercise={benchWithSets(2)} onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Remove" })).not.toHaveAttribute("aria-busy");
  });
});
