import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { MODALITY_VALUES, type Equipment, type MuscleGroup } from "@sin/core";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { cssRuleBody, readSource } from "../../test/sourceScan";
import radioStyles from "../../ui/RadioChip.module.css";
import { EMPTY_EXERCISE_FIELDS, ExerciseFields, toCreateExerciseInput, type ExerciseFieldValues } from "./ExerciseFields";

const MUSCLES: MuscleGroup[] = [
  { id: "chest", name: "Chest", displayOrder: 1 },
  { id: "biceps", name: "Biceps", displayOrder: 2 },
];
const EQUIPMENT: Equipment[] = [{ id: "barbell", name: "Barbell", displayOrder: 1 }];

function Harness(props: {
  idPrefix?: string;
  modalityLabel?: string;
  muscleGroups?: readonly MuscleGroup[] | undefined;
  nameNotice?: ReactNode;
  onChange?: (next: ExerciseFieldValues) => void;
}) {
  const [values, setValues] = useState<ExerciseFieldValues>(EMPTY_EXERCISE_FIELDS);
  const [open, setOpen] = useState(false);
  return (
    <ExerciseFields
      values={values}
      onChange={(next) => {
        props.onChange?.(next);
        setValues(next);
      }}
      {...(props.idPrefix ? { idPrefix: props.idPrefix } : {})}
      {...(props.modalityLabel ? { modalityLabel: props.modalityLabel } : {})}
      muscleGroups={"muscleGroups" in props ? props.muscleGroups : MUSCLES}
      equipment={EQUIPMENT}
      detailsOpen={open}
      onDetailsOpenChange={setOpen}
      nameNotice={props.nameNotice}
    />
  );
}

describe("10.4 AC26 — ExerciseFields is the one set of create-exercise inputs", () => {
  it("defaults match CreateExerciseForm: ids, Type legend, More details closed", () => {
    render(<Harness />);
    expect(screen.getByLabelText("Name")).toHaveAttribute("id", "exercise-name");
    expect(screen.getByRole("group", { name: "Type" })).toBeInTheDocument();
    expect(screen.getByText("More details").closest("details")).not.toHaveAttribute("open");
  });

  it("idPrefix and modalityLabel: two instances never share ids or a radio group", async () => {
    render(
      <>
        <Harness idPrefix="import-card-0-new" modalityLabel="Type" />
        <Harness idPrefix="import-card-1-new" modalityLabel="Type" />
      </>,
    );
    const radios = screen.getAllByRole("radio", { name: "Duration" });
    expect(new Set(radios.map((r) => r.getAttribute("name")))).toEqual(new Set(["import-card-0-new-modality", "import-card-1-new-modality"]));
    await userEvent.click(radios[0]!);
    expect(radios[1]).not.toBeChecked();
    expect(screen.getAllByRole("group", { name: "Type" })).toHaveLength(2);
    const names = screen.getAllByLabelText("Name").map((el) => el.id);
    expect(new Set(names).size).toBe(2);
  });

  it("controlled: onChange receives the whole next value; choosing a primary drops it from the secondaries", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await userEvent.click(screen.getByText("More details"));
    const secondaries = screen.getByRole("group", { name: "Secondary muscles (up to 4)" });
    await userEvent.click(within(secondaries).getByRole("checkbox", { name: "Chest" }));
    expect(onChange).toHaveBeenLastCalledWith({ ...EMPTY_EXERCISE_FIELDS, secondaryMuscleIds: ["chest"] });
    await userEvent.selectOptions(screen.getByLabelText("Primary muscle"), "chest");
    expect(onChange).toHaveBeenLastCalledWith({ ...EMPTY_EXERCISE_FIELDS, primaryMuscleId: "chest", secondaryMuscleIds: [] });
  });

  it("17.7 AC7 — Primary muscle and Equipment are drawn by Select, with the same names", async () => {
    render(<Harness onChange={vi.fn()} />);
    await userEvent.click(screen.getByText("More details"));
    for (const name of ["Primary muscle", "Equipment"]) {
      const select = screen.getByRole("combobox", { name });
      expect(select).toHaveValue("");
      expect(select.parentElement?.tagName).toBe("SPAN");
      expect(select.parentElement?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    }
  });

  it("no reference data → no More details", () => {
    render(<Harness muscleGroups={undefined} />);
    expect(screen.queryByText("More details")).toBeNull();
  });

  it("nameNotice renders under the Name field", () => {
    render(<Harness nameNotice={<p>Notice here</p>} />);
    expect(screen.getByText("Notice here")).toBeInTheDocument();
  });

  it("toCreateExerciseInput trims and nulls", () =>
    expect(toCreateExerciseInput({ ...EMPTY_EXERCISE_FIELDS, name: "  Curl ", modality: "weight_reps" })).toEqual({
      name: "Curl",
      modality: "weight_reps",
      primaryMuscleId: null,
      secondaryMuscleIds: [],
      equipmentId: null,
    }));
});

describe("17.13 AC8 — the legend reads Type", () => {
  it("with no modalityLabel the type group is named Type; a passed label still wins", () => {
    const { unmount } = render(<Harness />);
    expect(screen.getByRole("group", { name: "Type" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Modality" })).toBeNull();
    unmount();
    render(<Harness modalityLabel="Kind" />);
    expect(screen.getByRole("group", { name: "Kind" })).toBeInTheDocument();
  });
});

describe("18.1 AC1 — eight types", () => {
  it("the radio values are MODALITY_VALUES, in order", () => {
    render(<Harness />);
    expect(screen.getAllByRole("radio").map((r) => (r as HTMLInputElement).value)).toEqual([...MODALITY_VALUES]);
  });
  it("no source file under src/ names CREATABLE_MODALITIES", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.(ts|tsx)$/.test(entry.name) && !path.endsWith("ExerciseFields.test.tsx") && readFileSync(path, "utf8").includes("CREATABLE_MODALITIES")) hits.push(path);
      }
    };
    walk(root);
    expect(hits).toEqual([]);
  });
});

describe("18.1 AC3 — a hint under the choices", () => {
  it("shows nothing before a choice", () => {
    render(<Harness />);
    expect(screen.queryByText("Calories only, like an Echo Bike.")).toBeNull();
    expect(screen.getByRole("group", { name: "Type" })).not.toHaveAttribute("aria-describedby");
  });
  it("after choosing Calories the hint shows and describes the group", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("radio", { name: "Calories" }));
    const hint = screen.getByText("Calories only, like an Echo Bike.");
    expect(screen.getByRole("group", { name: "Type" }).getAttribute("aria-describedby")?.split(" ")).toContain(hint.id);
    await user.click(screen.getByRole("radio", { name: "Weight + duration" }));
    expect(screen.getByText("Weight and time, like a weighted hold.")).toBeInTheDocument();
    expect(screen.queryByText("Calories only, like an Echo Bike.")).toBeNull();
  });
});

describe("minor 552 — the secondary muscles are CheckboxChips", () => {
  const SIX: MuscleGroup[] = ["Chest", "Biceps", "Triceps", "Back", "Lats", "Core"].map((name, i) => ({ id: name.toLowerCase(), name, displayOrder: i + 1 }));
  const secondary = () => within(screen.getByRole("group", { name: "Secondary muscles (up to 4)" })).getAllByRole("checkbox");

  it("minor 552: each secondary muscle is drawn on RadioChip's chip, and ExerciseFields has no chip rules of its own", async () => {
    render(<Harness />);
    await userEvent.click(screen.getByText("More details"));
    for (const box of secondary()) expect(box.closest("label")!.className).toBe(radioStyles.chip);
    expect(() => cssRuleBody(readSource(import.meta.url, "./ExerciseFields.module.css"), ".choice")).toThrow();
  });

  it("Review Focus 1: four chosen, the rest can't be; clearing one frees them", async () => {
    render(<Harness muscleGroups={SIX} />);
    await userEvent.click(screen.getByText("More details"));
    for (const box of secondary().slice(0, 4)) await userEvent.click(box);
    const [a, b, c, d, e, f] = secondary();
    for (const box of [a, b, c, d]) expect(box).toBeEnabled();
    for (const box of [e, f]) expect(box).toBeDisabled();
    await userEvent.click(a!);
    for (const box of secondary()) expect(box).toBeEnabled();
  });
});
