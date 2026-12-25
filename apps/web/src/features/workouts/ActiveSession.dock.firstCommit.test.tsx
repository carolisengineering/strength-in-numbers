import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { auth } from "../../test/authStub";
import { setDockForm } from "../../test/desktop";
import { ME, USER_ID } from "../../test/env";
import { quiet } from "../../test/quiet";
import { makeWorkoutDetail, refusedFinishOp } from "../../test/workoutFixtures";
import { localStorageAdapter } from "../../storage/storage";
import { outboxKey } from "./outbox/outbox";
import { createWorkoutFake } from "../../test/workoutFake";
import { cleanupApp, prepareApp, renderApp } from "../../test/workoutHarness";
import { ME_QUERY_KEY } from "../me/useMe";
import { WORKOUT_KEYS } from "./queries";

// Each scroll records whether the dock already held the panel then: only then has <main> taken its docked height.
const scrolls: { target: Element; dockReady: boolean }[] = [];
beforeEach(() => {
  setDockForm("full");
  scrolls.length = 0;
  Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
    scrolls.push({ target: this, dockReady: document.querySelector("[data-dock-slot] form") !== null });
  });
});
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

  it("minor 1357 (final review): the open's reveal waits until the dock holds the panel, so it measures the list it will show", () => {
    const active = makeWorkoutDetail({ exercises: [{ modality: "weight_reps", name: "Squat" }] });
    prepareApp({ auth, fake: createWorkoutFake({ active }) });
    renderApp("/app/workouts", undefined, {
      prime: (client) => {
        client.setQueryData(ME_QUERY_KEY, ME);
        client.setQueryData(WORKOUT_KEYS.active, active);
      },
    });
    const heading = screen.getByRole("heading", { name: "Squat" });
    const reveal = scrolls.filter((call) => call.target === heading);
    expect(reveal).toHaveLength(1);
    expect(reveal[0]!.dockReady).toBe(true);
  });

  it("minor 1357 (code review): a refused finish's banner still scrolls after the open's reveal, so the reveal can't push it away", async () => {
    const active = makeWorkoutDetail({ exercises: [{ modality: "weight_reps", name: "Squat" }] });
    prepareApp({ auth, fake: createWorkoutFake({ active }) });
    const refused = refusedFinishOp(active, { status: 409, type: "workout-already-finished", requestId: "r-1357" });
    localStorageAdapter().set(outboxKey(USER_ID), JSON.stringify({ v: 1, userId: USER_ID, idMap: {}, ops: [refused] }));
    renderApp("/app/workouts", undefined, {
      prime: (client) => {
        client.setQueryData(ME_QUERY_KEY, ME);
        client.setQueryData(WORKOUT_KEYS.active, active);
      },
    });
    const heading = screen.getByRole("heading", { name: "Squat" });
    const headingAt = scrolls.findIndex((call) => call.target === heading);
    const bannerAt = scrolls.findIndex((call) => call.target !== heading && call.target.querySelector("[role='alert'], [data-request-id], button") !== null);
    expect(headingAt).toBeGreaterThanOrEqual(0);
    expect(bannerAt).toBeGreaterThan(headingAt);
    await quiet();
  });
});
