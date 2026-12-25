import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { auth } from "../../test/authStub";
import { setDockForm } from "../../test/desktop";
import { ME } from "../../test/env";
import { makeWorkoutDetail } from "../../test/workoutFixtures";
import { createWorkoutFake } from "../../test/workoutFake";
import { cleanupApp, prepareApp, renderApp } from "../../test/workoutHarness";
import { ME_QUERY_KEY } from "../me/useMe";
import { WORKOUT_KEYS } from "./queries";

beforeEach(() => setDockForm("full"));
afterEach(() => cleanupApp());

/** Whether `node` is, or holds, a `<form>`. */
const holdsForm = (node: Node): boolean => node instanceof Element && (node.matches("form") || node.querySelector("form") !== null);

describe("minor 1357 — a direct load draws the panel in the dock from the first commit", () => {
  it("minor 1357: with every answer cached, the panel is never mounted in <main> on the way to the dock", () => {
    const active = makeWorkoutDetail({ exercises: [{ modality: "weight_reps", name: "Squat" }] });
    prepareApp({ auth, fake: createWorkoutFake({ active }) });
    // React writes the first commit as one append to the test's container; any later insertion or removal of a form
    // under <main> is the panel mounting in the card and moving.
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((batch) => records.push(...batch));
    observer.observe(document.body, { childList: true, subtree: true });

    renderApp("/app/workouts", undefined, {
      prime: (client) => {
        client.setQueryData(ME_QUERY_KEY, ME);
        client.setQueryData(WORKOUT_KEYS.active, active);
      },
    });

    // The precondition (no await): the session is drawn by the time the first render returns, so this test can see
    // its first commit at all.
    expect(screen.queryByRole("form")).not.toBeNull();
    records.push(...observer.takeRecords());
    observer.disconnect();
    const main = screen.getByRole("main");
    const inMain = records.filter((record) => main.contains(record.target));
    expect(inMain.flatMap((record) => [...record.addedNodes, ...record.removedNodes]).filter(holdsForm)).toEqual([]);
    expect(main.querySelector("form")).toBeNull();
  });
});
