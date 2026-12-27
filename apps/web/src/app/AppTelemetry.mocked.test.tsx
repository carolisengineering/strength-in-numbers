import { screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { startTelemetry } from "../observability/telemetrySender";
import { registerVitals } from "../observability/vitals";
import { auth } from "../test/authStub";
import { observability } from "../test/observabilityStub";
import { createWorkoutFake } from "../test/workoutFake";
import { cleanupApp, prepareApp, renderApp } from "../test/workoutHarness";

afterEach(() => cleanupApp());

describe("13.2 AC27 — tests stay quiet", () => {
  it("the sender is the setup's spy in a file that doesn't unmock it", () => {
    expect(vi.isMockFunction(startTelemetry)).toBe(true);
    expect(vi.isMockFunction(registerVitals)).toBe(true);
  });

  it("a signed-in render starts the sender once, and leaving stops it", async () => {
    prepareApp({ auth, fake: createWorkoutFake({ active: null }) });
    const { router } = renderApp("/app/workouts");
    expect(await screen.findByRole("button", { name: "Start empty workout" })).toBeInTheDocument();
    expect(observability.startTelemetry).toHaveBeenCalledTimes(1);
    expect(observability.registerVitals).toHaveBeenCalledTimes(1);
    expect(observability.startTelemetry.mock.calls[0]![0]).toEqual(expect.objectContaining({ post: expect.any(Function) }));
    expect(observability.stopTelemetry).not.toHaveBeenCalled();
    auth.state.isAuthenticated = false;
    await router.navigate("/");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Start empty workout" })).not.toBeInTheDocument());
    expect(observability.stopTelemetry).toHaveBeenCalledTimes(1);
  });
});
