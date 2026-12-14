import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CreateSet, SetEntry } from "@sin/core";

import { ApiError } from "../../api/problem";
import { observability } from "../../test/observabilityStub";
import { fakeClient, makeQueryClient, wrapperWith } from "../../test/workoutHarness";
import { makeSet, makeWorkoutDetail } from "../../test/workoutFixtures";
import { EntryRow, type LoggedEvent } from "./EntryRow";
import { DOUBLE_TAP_MS } from "./logAction";

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

const EXERCISE = makeWorkoutDetail({ exercises: [{ modality: "weight_reps", name: "Bench", sets: [makeSet({ setNumber: 1, weight: 60, reps: 8, weightKg: 60 })] }] }).exercises[0]!;
const FAILED = "Couldn't log set — try again";

type CreateAnswer = (body: CreateSet) => Promise<SetEntry>;
const saved: CreateAnswer = (body) =>
  Promise.resolve(makeSet({ setNumber: 2, weight: body.weight, reps: body.reps, setType: body.setType, clientGeneratedId: body.clientGeneratedId }));

/** The row alone, over a fake client, so the test owns `onLogged` (the live screen passes its own). */
function setup(onLogged: (event: LoggedEvent) => void, answer: CreateAnswer = saved) {
  const creates: CreateSet[] = [];
  const client = fakeClient({
    createSet: (_id, body) => {
      creates.push(body);
      return answer(body);
    },
  });
  render(<EntryRow exercise={EXERCISE} unitPreference="kg" onGone={vi.fn()} onLogged={onLogged} logExtra />, {
    wrapper: wrapperWith(makeQueryClient(), client),
  });
  return { creates };
}

const logTap = () => fireEvent.click(screen.getByRole("button", { name: /^Log / }));
const thrower = () =>
  vi.fn<(event: LoggedEvent) => void>(() => {
    throw new TypeError("boom");
  });
const afterLogReports = () => observability.reportError.mock.calls.filter(([, context]) => (context as { op?: string }).op === "after-log");

describe("refactor 2 F §2.1 — a fault after a saved set is not a failed log", () => {
  it("an onLogged that throws shows no error and reports after-log", async () => {
    const onLogged = thrower();
    const { creates } = setup(onLogged);
    logTap();
    await waitFor(() => expect(onLogged).toHaveBeenCalledTimes(1));
    expect(creates).toHaveLength(1);
    await waitFor(() => expect(observability.reportError).toHaveBeenCalled());
    expect(screen.queryByText(FAILED)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(observability.reportError).toHaveBeenCalledTimes(1);
    expect(observability.reportError).toHaveBeenCalledWith(expect.any(TypeError), { source: "workouts", op: "after-log" });
    expect(observability.reportError).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ op: "create-set" }));
  });

  it("the next tap logs the next set", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    const onLogged = thrower();
    const { creates } = setup(onLogged);
    logTap();
    await waitFor(() => expect(onLogged).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(afterLogReports()).toHaveLength(1));
    vi.setSystemTime(1_000_000 + DOUBLE_TAP_MS + 1);
    logTap();
    await waitFor(() => expect(creates).toHaveLength(2));
    expect(creates[1]!.clientGeneratedId).not.toBe(creates[0]!.clientGeneratedId);
  });

  it("the same when the lifter typed since the tap", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const onLogged = thrower();
    const { creates } = setup(onLogged, (body) => held.then(() => saved(body)));
    logTap();
    await waitFor(() => expect(creates).toHaveLength(1));
    fireEvent.change(screen.getByLabelText("Reps"), { target: { value: "11" } });
    release();
    await waitFor(() => expect(onLogged).toHaveBeenCalledTimes(1));
    expect(onLogged.mock.calls[0]![0].advance).toBe(false);
    await waitFor(() => expect(afterLogReports()).toHaveLength(1));
    expect(screen.queryByText(FAILED)).toBeNull();
    expect(observability.reportError).toHaveBeenCalledTimes(1);
  });

  it("a failed request is handled as before", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    const onLogged = vi.fn<(event: LoggedEvent) => void>();
    let fail = true;
    const { creates } = setup(onLogged, (body) =>
      fail ? Promise.reject(ApiError.http(new Response(null, { status: 500 }), "req-1", null)) : saved(body),
    );
    logTap();
    expect(await screen.findByText(FAILED)).toBeInTheDocument();
    expect(onLogged).not.toHaveBeenCalled();
    expect(observability.reportError).not.toHaveBeenCalled();
    // The lock was released and no bookkeeping ran: the same attempt goes again, inside the double-tap window.
    fail = false;
    logTap();
    await waitFor(() => expect(creates).toHaveLength(2));
    expect(creates[1]!.clientGeneratedId).toBe(creates[0]!.clientGeneratedId);
    await waitFor(() => expect(onLogged).toHaveBeenCalledTimes(1));
  });
});
