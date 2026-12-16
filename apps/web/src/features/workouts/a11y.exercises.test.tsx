// Workouts accessibility, the Exercises screens (refactor 2 PR 8a: split from a11y.test.tsx by area).
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makePersonalRecord, makeProgressPoint } from "../../test/workoutFixtures";
import { createWorkoutFake } from "../../test/workoutFake";
import { prepareApp, renderApp } from "../../test/workoutHarness";
import { hasTapTarget, stripTsComments } from "../../test/sourceScan";
import { auth } from "../../test/authStub";
import { css, registerA11ySetup } from "./a11y.shared";

registerA11ySetup();

describe("08.1 AC25 / 18.2 AC5 — Exercises screens, accessibly", () => {
  const ID = "10000000-0000-4000-8000-0000000000b1";

  it("list: one h1, a named list of links", async () => {
    prepareApp({ auth, fake: createWorkoutFake({ records: [makePersonalRecord({ exerciseId: ID })] }) });
    renderApp("/app/exercises/records");
    const list = await screen.findByRole("list", { name: "Exercises" });
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    for (const link of within(list).getAllByRole("link")) expect(link).toHaveAccessibleName();
  });

  it("exercise: one h1, a named svg, named groups of pressed buttons, a live readout, nothing focusable in the svg", async () => {
    prepareApp({
      auth,
      fake: createWorkoutFake({
        progress: { [ID]: [makeProgressPoint({ localDate: "2026-09-01" }), makeProgressPoint({ localDate: "2026-10-01" })] },
        records: [makePersonalRecord({ exerciseId: ID })],
      }),
    });
    renderApp(`/app/exercises/${ID}`);
    const svg = await screen.findByRole("img");
    expect(svg).toHaveAccessibleName();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    for (const name of ["Metric", "Range"]) {
      for (const b of within(screen.getByRole("group", { name })).getAllByRole("button")) {
        expect(b).toHaveAccessibleName();
        expect(b).toHaveAttribute("aria-pressed");
      }
    }
    expect(document.querySelector("[aria-live='polite']")).not.toBeNull();
    expect(svg.querySelectorAll("[tabindex], a, button")).toHaveLength(0);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["../../ui/LinkRow.module.css", ".row"],
    ["../../ui/EmptyState.module.css", ".emptyLink"],
    ["../progress/ExerciseProgressBody.module.css", ".session"],
  ])("%s %s carries min-height: var(--tap-target-min)", (file, selector) => {
    expect(hasTapTarget(css[file], selector)).toBe(true);
  });

  it("no raw interactive element in progress/ or exercises/ is left unstyled", () => {
    const sources = import.meta.glob(["../progress/*.tsx", "!../progress/*.test.tsx", "../exercises/*.tsx", "!../exercises/*.test.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    expect(Object.keys(sources).length).toBeGreaterThan(0);
    const unstyled: string[] = [];
    for (const [path, source] of Object.entries(sources)) {
      for (const [tag] of stripTsComments(source).matchAll(/<(?:button|select|input|summary|Link|a)\b(?:=>|[^>])*>/g)) {
        if (!/className=/.test(tag)) unstyled.push(`${path}: ${tag.slice(0, 60)}`);
      }
    }
    expect(unstyled).toEqual([]);
  });
});
