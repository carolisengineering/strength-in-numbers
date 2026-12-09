import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { cssRuleBody, readSource } from "../../test/sourceScan";
import { makeWorkoutDetail } from "../../test/workoutFixtures";
import { ExerciseList, listClasses, type ExerciseListProps } from "./ExerciseList";
import listStyles from "./ExerciseList.module.css";
import { sectionSegments } from "./sectionSegments";
import { supersetRows } from "./supersetRows";

/** A loose exercise first, then a timed section "Finisher" holding one. */
function segmentsOf() {
  const workout = makeWorkoutDetail({
    sections: [{ name: "Finisher", notes: "Go hard", timer: { format: "amrap", capSeconds: 600 } }],
    exercises: [
      { modality: "weight_reps", name: "Bench Press" },
      { modality: "weight_reps", name: "Row", sectionIndex: 0 },
    ],
  });
  return { workout, segments: sectionSegments(supersetRows(workout.exercises), workout.sections) };
}

function renderList(over: Partial<ExerciseListProps> = {}) {
  const { workout, segments } = segmentsOf();
  const props: ExerciseListProps = {
    busy: false,
    hint: "Add your first exercise",
    empty: false,
    segments,
    renderRow: (row) => <p key={row.exercise.id} data-testid="row">{row.exercise.exerciseNameSnapshot}</p>,
    sectionActions: { openEdit: vi.fn(), editRefFor: () => () => {} },
    resultActions: { open: vi.fn(), logResultRefFor: () => () => {} },
    pending: null,
    children: <p data-testid="list-end">end</p>,
    ...over,
  };
  const view = render(<ExerciseList {...props} />);
  return { ...view, workout, segments, props };
}

describe("refactor 8b — ExerciseList", () => {
  it("shows the hint only when the list is empty and nothing is being added", () => {
    const { rerender, props } = renderList({ empty: true, segments: [] });
    expect(screen.getByText("Add your first exercise")).toBeInTheDocument();
    rerender(<ExerciseList {...props} empty pending={{ name: "Bench Press" }} />);
    expect(screen.queryByText("Add your first exercise")).not.toBeInTheDocument();
    rerender(<ExerciseList {...props} empty={false} />);
    expect(screen.queryByText("Add your first exercise")).not.toBeInTheDocument();
  });

  it("is aria-busy while busy, and carries no aria-busy otherwise", () => {
    const { container, rerender, props } = renderList({ busy: true });
    const list = container.firstElementChild!;
    expect(list).toHaveAttribute("aria-busy", "true");
    rerender(<ExerciseList {...props} busy={false} />);
    expect(container.firstElementChild).not.toHaveAttribute("aria-busy");
  });

  it("draws a headed segment as a section with its heading, note and rows, and a loose one as bare rows", () => {
    const { container } = renderList();
    const section = screen.getByRole("region", { name: "Finisher" });
    expect(within(section).getByText("Go hard")).toBeInTheDocument();
    expect(within(section).getByText("Row")).toBeInTheDocument();
    const bench = screen.getByText("Bench Press");
    expect(section).not.toContainElement(bench);
    expect(bench.parentElement).toBe(container.firstElementChild);
  });

  it("wires the section's Edit and Log result to the screen's actions", () => {
    const { segments, props } = renderList();
    const sectionId = segments.find((s) => s.heading === "Finisher")!.sectionId!;
    within(screen.getByRole("region", { name: "Finisher" })).getByRole("button", { name: /^Edit/ }).click();
    expect(props.sectionActions.openEdit).toHaveBeenCalledWith(sectionId);
    within(screen.getByRole("region", { name: "Finisher" })).getByRole("button", { name: /Log result/ }).click();
    expect(props.resultActions.open).toHaveBeenCalledWith(sectionId);
  });

  it("passes sectionExtras' props to a timed section", () => {
    const sectionExtras = vi.fn(() => ({ sync: { state: "pending" as const }, syncText: { pending: "Not saved yet", failed: "Not saved" } }));
    const { segments } = renderList({ sectionExtras });
    expect(sectionExtras).toHaveBeenCalledWith(segments.find((s) => s.heading === "Finisher"));
    expect(within(screen.getByRole("region", { name: "Finisher" })).getByText("Not saved yet")).toBeInTheDocument();
  });

  it("draws the pending placeholder after the rows, aria-busy, and the children after it", () => {
    const { container } = renderList({ pending: { name: "Bench Press" } });
    const placeholder = screen.getByText("Adding Bench Press…").parentElement!;
    expect(placeholder).toHaveAttribute("aria-busy", "true");
    const children = [...container.firstElementChild!.children];
    const at = children.indexOf(placeholder);
    expect(at).toBe(children.length - 2);
    expect(children[at + 1]).toBe(screen.getByTestId("list-end"));
  });

  it("draws its row classes from its own stylesheet, so both screens draw the same names (minor 828)", () => {
    expect(listClasses.slot).toBe(listStyles.slot);
    expect(listClasses.grouped).toBe(listStyles.grouped);
    expect(listClasses.joint).toBe(listStyles.joint);
    expect(listClasses.listEnd).toBe(listStyles.listEnd);
    expect(listClasses.limit).toBe(listStyles.limit); // minor 916
    expect(listStyles.limit).toMatch(/limit/);
  });

  it("Review Focus 5: the live screen's stylesheet no longer has the list's rules", () => {
    // Vitest doesn't process CSS, so a module import answers any key; read the stylesheet's rules instead.
    const css = readSource(import.meta.url, "./ActiveSession.module.css");
    for (const name of [".cards", ".slot", ".grouped", ".joint", ".listEnd"]) {
      expect(() => cssRuleBody(css, name), name).toThrow();
    }
  });
});
