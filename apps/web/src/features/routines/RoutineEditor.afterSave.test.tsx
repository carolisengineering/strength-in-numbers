import { screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Minor 1155: the editor's own post-save navigation (the first replace onto a routine's page) throws, so its `onSaved`
// throws after the routine is written. Every later navigation, the fallback's included, goes through.
const nav = vi.hoisted(() => ({ thrown: false, disarmThrows: false }));
vi.mock("react-router", async (original) => {
  const real = await original<typeof import("react-router")>();
  return {
    ...real,
    useNavigate: () => {
      const navigate = real.useNavigate();
      return ((to: unknown, options?: { replace?: boolean }) => {
        if (!nav.thrown && typeof to === "string" && /^\/app\/workouts\/routines\/[^/]+$/.test(to) && options?.replace) {
          nav.thrown = true;
          throw new Error("navigation failed");
        }
        return navigate(to as never, options);
      }) as ReturnType<typeof real.useNavigate>;
    },
  };
});

// Minor 1298: the leave guard's first `disarm` can be made to throw, so `onSaved` throws before it navigates and only
// the fallback's own `disarm` lets the navigation through.
vi.mock("../../ui/useLeaveGuard", async (original) => {
  const real = await original<typeof import("../../ui/useLeaveGuard")>();
  return {
    useLeaveGuard: (...args: Parameters<typeof real.useLeaveGuard>) => {
      const guard = real.useLeaveGuard(...args);
      return {
        ...guard,
        disarm: () => {
          if (nav.disarmThrows) {
            nav.disarmThrows = false;
            throw new Error("disarm failed");
          }
          guard.disarm();
        },
      };
    },
  };
});

import { catalog } from "../../test/routineFixtures";
import { addFromPicker } from "../../test/routineHarness";
import { createWorkoutFake } from "../../test/workoutFake";
import { cleanupApp, prepareApp, renderApp } from "../../test/workoutHarness";
import { auth } from "../../test/authStub";
import { observability } from "../../test/observabilityStub";
import { SAVE_FAILED } from "./messages";

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  nav.thrown = false;
  nav.disarmThrows = false;
});
afterEach(() => cleanupApp());

async function saveNewRoutine() {
  const fake = createWorkoutFake({ catalog });
  prepareApp({ auth, catalog, fake });
  const app = renderApp("/app/workouts/routines/new");
  await screen.findByRole("heading", { level: 1, name: "New routine" });
  await app.user.type(screen.getByLabelText("Name"), "Legs");
  await addFromPicker(app.user, /Bench Press/);
  await app.user.click(screen.getByRole("button", { name: "Save" }));
  return { fake, ...app };
}

describe("minor 1155 — a throw after a landed save opens the routine's page", () => {
  it("minor 1155: the routine is saved once, no save failure shows, and the lifter lands on its page", async () => {
    const { fake, router } = await saveNewRoutine();
    await waitFor(() => expect(fake.state.routines.size).toBe(1));
    const [id] = [...fake.state.routines.keys()];
    await waitFor(() => expect(router.state.location.pathname).toBe(`/app/workouts/routines/${id}`));
    expect(fake.requestsTo("POST", "/v1/routines")).toHaveLength(1);
    expect(screen.queryByText(SAVE_FAILED)).not.toBeInTheDocument();
    expect(observability.reportError).toHaveBeenCalledWith(expect.any(Error), { source: "routines", op: "after-save" });
  });

  it("Review Focus 1: the fallback leaves without asking", async () => {
    await saveNewRoutine();
    expect(await screen.findByRole("heading", { level: 1, name: "Legs" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Discard changes?" })).not.toBeInTheDocument();
  });
});

describe("minor 1298 — the fallback disarms the leave guard itself", () => {
  it("minor 1298: onSaved throws before it disarms, and the fallback still leaves without asking", async () => {
    nav.thrown = true; // the navigation itself goes through here
    nav.disarmThrows = true;
    const { fake, router } = await saveNewRoutine();
    await waitFor(() => expect(fake.state.routines.size).toBe(1));
    const [id] = [...fake.state.routines.keys()];
    await waitFor(() => expect(router.state.location.pathname).toBe(`/app/workouts/routines/${id}`));
    expect(await screen.findByRole("heading", { level: 1, name: "Legs" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Discard changes?" })).not.toBeInTheDocument();
  });
});
