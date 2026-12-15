import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { auth } from "../../test/authStub";
import { observability } from "../../test/observabilityStub";
import { stubOnline } from "../../test/onlineStub";
import { finishButton } from "../../test/sessionHelpers";
import { makeSet, type ExerciseSpec } from "../../test/workoutFixtures";
import { problemResponse } from "../../test/workoutFake";
import { cleanupApp, startLiveSession } from "../../test/workoutHarness";
import { REFUSED_LEAD } from "./messages";

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanupApp();
});
stubOnline();

const oneSet: ExerciseSpec[] = [{ modality: "weight_reps", name: "X", sets: [makeSet({ setNumber: 1, weight: 60, reps: 8 })] }];
const FINISH_PATCH = { method: "PATCH", path: /^\/v1\/workouts\/[^/]+$/ } as const;
const finishReports = () => observability.reportError.mock.calls.filter(([, context]) => (context as { op?: string }).op === "finish");

async function refuseFinish(response: () => Response) {
  const { fake, user } = await startLiveSession(auth, { exercises: oneSet });
  fake.failNext(FINISH_PATCH, response);
  await user.click(finishButton());
  await user.click(within(screen.getByRole("dialog", { name: "Finish workout?" })).getByRole("button", { name: "Finish" }));
  await screen.findByText(new RegExp(REFUSED_LEAD.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
}

describe("refactor 2 PR 3b §4.3 — the provider reports a refused finish nobody predicted", () => {
  it("a 409 with a slug the finish has no sentence for is reported once under workouts / finish", async () => {
    await refuseFinish(() => problemResponse(409, "something-new"));
    expect(finishReports()).toHaveLength(1);
    expect(finishReports()[0]![1]).toEqual({ source: "workouts", op: "finish" });
  });

  it.each([
    ["409 incomplete-working-sets", () => problemResponse(409, "incomplete-working-sets")],
    // A 5xx or the network keeps the finish queued, so it never reaches onFinishFailed; a validation 422 is refused.
    ["422 validation-error", () => problemResponse(422, "validation-error", { errors: [{ path: "endedAt", message: "Before startedAt" }] })],
  ])("a %s is expected and not reported", async (_name, response) => {
    await refuseFinish(response);
    expect(finishReports()).toEqual([]);
  });
});
