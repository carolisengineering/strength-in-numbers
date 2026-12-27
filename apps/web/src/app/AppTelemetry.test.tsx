import { cleanup, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The test setup mocks the sender and `track` for every file (Spec 13.2 AC27); here the real ones run end to end.
vi.unmock("../observability/telemetrySender");
vi.unmock("../observability/track");

import { TELEMETRY_PATH } from "../api/quietPost";
import { resetTelemetryForTests } from "../observability/telemetrySender";
import { track } from "../observability/track";
import { auth } from "../test/authStub";
import { API_BASE_URL } from "../test/env";
import { server } from "../test/msw/server";
import { observability } from "../test/observabilityStub";
import { quiet } from "../test/quiet";
import { createWorkoutFake } from "../test/workoutFake";
import { cleanupApp, prepareApp, renderApp } from "../test/workoutHarness";

/** Counts telemetry requests, answering each with `status`. */
function telemetryAnswering(status: number): { count: () => number } {
  let count = 0;
  server.use(
    http.post(`${API_BASE_URL}${TELEMETRY_PATH}`, () => {
      count += 1;
      return status === 204 ? new HttpResponse(null, { status }) : HttpResponse.json({ type: "x" }, { status });
    }),
  );
  return { count: () => count };
}

/** The tab goes to the background: the sender's one `keepalive` send, with no clock to wait on. */
function hideTab(): void {
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  resetTelemetryForTests();
  prepareApp({ auth, fake: createWorkoutFake({ active: null }) });
});
afterEach(() => {
  cleanup();
  delete (document as { visibilityState?: unknown }).visibilityState;
  resetTelemetryForTests();
  cleanupApp();
});

describe("13.2 AC23 — signed-in only", () => {
  it("the front door sends nothing", async () => {
    const telemetry = telemetryAnswering(204);
    auth.state.isAuthenticated = false;
    renderApp("/");
    expect(await screen.findByRole("button", { name: "Log in" })).toBeInTheDocument();
    track("profile_saved");
    hideTab();
    await quiet();
    expect(telemetry.count()).toBe(0);
  });

  it("/callback sends nothing", async () => {
    const telemetry = telemetryAnswering(204);
    auth.state.isLoading = true;
    renderApp("/callback");
    track("profile_saved");
    hideTab();
    await quiet();
    expect(telemetry.count()).toBe(0);
  });

  it("signed in, an event goes out when the tab hides; after the layout goes, nothing does", async () => {
    const telemetry = telemetryAnswering(204);
    renderApp("/app/workouts");
    expect(await screen.findByRole("button", { name: "Start empty workout" })).toBeInTheDocument();
    track("profile_saved");
    hideTab();
    await quiet();
    expect(telemetry.count()).toBe(1);
    cleanup();
    track("profile_saved");
    document.dispatchEvent(new Event("visibilitychange"));
    await quiet();
    expect(telemetry.count()).toBe(1);
  });
});

describe("13.2 AC22 — a telemetry 401 can't sign the lifter out", () => {
  it("the 401 leaves the session, the screen and the reports as they were", async () => {
    const telemetry = telemetryAnswering(401);
    renderApp("/app/workouts");
    expect(await screen.findByRole("button", { name: "Start empty workout" })).toBeInTheDocument();
    track("profile_saved");
    hideTab();
    await quiet();
    expect(telemetry.count()).toBe(1);
    expect(auth.state.logout).not.toHaveBeenCalled();
    expect(observability.reportError).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Start empty workout" })).toBeInTheDocument();
  });
});
