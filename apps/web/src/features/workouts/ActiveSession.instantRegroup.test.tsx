import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { API_BASE_URL } from "../../test/catalogHarness";
import { server } from "../../test/msw/server";
import { quiet } from "../../test/quiet";
import { makeSet, makeWorkoutDetail, type ExerciseSpec } from "../../test/workoutFixtures";
import { problemResponse, type WorkoutFake } from "../../test/workoutFake";
import { cleanupApp, deferred, renderApp, startLiveSession } from "../../test/workoutHarness";
import { card as cardByName, changeTimeButton, finishButton, linkToggle, logButton, makeCurrent, optionsButton, showLinks, activeReads } from "../../test/sessionHelpers";
import { auth } from "../../test/authStub";
import { observability } from "../../test/observabilityStub";
import { EDIT_COPY } from "./edit/editCopy";
import { WORKOUT_KEYS } from "./queries";
import { REGROUP_SAVE_LIMIT_MS, regroupQueueFor } from "./regroupQueue";

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  onlineManager.setOnline(true);
  focusManager.setFocused(undefined);
  cleanupApp();
});

type User = ReturnType<typeof renderApp>["user"];
type Fake = WorkoutFake;

const ex = (name: string, supersetGroup: number | null = null, extra: Partial<ExerciseSpec> = {}): ExerciseSpec => ({
  modality: "weight_reps",
  name,
  supersetGroup,
  ...extra,
});
const withSet = (name: string): ExerciseSpec => ex(name, null, { sets: [makeSet({ setNumber: 1 })] });

function setup(exercises: ExerciseSpec[]) {
  return startLiveSession(auth, { exercises });
}

/**
 * Every exercise PATCH waits here before the fake sees it (the resolver returns nothing, so MSW goes on to the fake's
 * handler). `sent` counts PATCHes that left the app; `most` is the most that were ever in flight together.
 */
function holdPatches() {
  const gate = deferred<void>();
  const seen = { sent: 0, flying: 0, most: 0 };
  server.use(
    http.patch(`${API_BASE_URL}/v1/workout-exercises/:id`, async () => {
      seen.sent += 1;
      seen.flying += 1;
      seen.most = Math.max(seen.most, seen.flying);
      await gate.promise;
      seen.flying -= 1;
      return undefined;
    }),
  );
  return { seen, open: () => gate.resolve() };
}

const nameOf = (fake: Fake, id: string) => fake.state.active?.exercises.find((e) => e.id === id)?.exerciseNameSnapshot ?? id;
const patches = (fake: Fake) =>
  fake.requests
    .filter((r) => r.method === "PATCH" && r.path.startsWith("/v1/workout-exercises/"))
    .map((r) => [nameOf(fake, decodeURIComponent(r.path.split("/").pop()!)), r.body]);
const storedOrder = (fake: Fake) => fake.state.active!.exercises.map((e) => e.exerciseNameSnapshot);
const label = (name: string) => new RegExp(`^${name}(,|$)`);
const card = (name: string) => cardByName(label(name));
const names = () => screen.getAllByRole("article").map((a) => a.getAttribute("aria-label") ?? within(a).getByRole("heading", { level: 2 }).textContent);
const openOptions = async (user: User, name: string) => {
  await makeCurrent(user, label(name));
  const options = optionsButton(label(name));
  if (options.getAttribute("aria-expanded") !== "true") await user.click(options);
};
const moveButton = (name: string, direction: "up" | "down") => within(card(name)).getByRole("button", { name: direction === "up" ? "Move up" : "Move down" });
const addExercise = () => screen.getByRole("button", { name: "Add exercise" });
/** The queue has stopped and its re-read landed: the structure controls are live again. */
const drained = () => waitFor(() => expect(addExercise()).toBeEnabled());

describe("10.8 AC1 — a move redraws before its PATCH answers", () => {
  it("Move down on B in [A, B, C] shows [A, C, B] while the PATCH is held", async () => {
    const { fake, user } = await setup([ex("A"), ex("B"), ex("C")]);
    const hold = holdPatches();
    await openOptions(user, "B");
    await user.click(moveButton("B", "down"));

    await waitFor(() => expect(names()).toEqual(["A", "C", "B"]));
    await waitFor(() => expect(hold.seen.sent).toBe(1)); // minor 1256: the PATCH is sent after the redraw
    expect(patches(fake)).toEqual([]); // the server has not answered

    hold.open();
    await drained();
    expect(patches(fake)).toEqual([["B", { position: 2 }]]);
    expect(names()).toEqual(["A", "C", "B"]);
  });
});

describe("10.8 AC2 — a link and an unlink redraw before their PATCHes answer", () => {
  it("a link shows its bracket and labels at once, and the server then stores the same groups", async () => {
    const { fake, user } = await setup([ex("A"), ex("B"), ex("C", 4), ex("D", 4)]);
    const hold = holdPatches();
    await showLinks(user);
    await user.click(linkToggle("A", "B"));

    await waitFor(() => expect(names()).toEqual(["A, superset 1", "B, superset 1", "C, superset 2", "D, superset 2"]));
    expect(document.querySelectorAll("[data-bracket]").length).toBeGreaterThan(0);
    expect(patches(fake)).toEqual([]);

    hold.open();
    await drained();
    const stored = fake.state.active!.exercises.map((e) => e.supersetGroup);
    expect(stored[0]).not.toBeNull();
    expect(stored[1]).toBe(stored[0]);
    expect(stored.slice(2)).toEqual([4, 4]); // the untouched group keeps its number
    expect(names()).toEqual(["A, superset 1", "B, superset 1", "C, superset 2", "D, superset 2"]);
  });

  it("an unlink drops the bracket at once", async () => {
    const { fake, user } = await setup([ex("A", 1), ex("B", 1)]);
    const hold = holdPatches();
    await showLinks(user);
    await user.click(linkToggle("A", "B"));

    await waitFor(() => expect(names()).toEqual(["A", "B"]));
    expect(patches(fake)).toEqual([]);
    hold.open();
    await drained();
    expect(fake.state.active!.exercises.map((e) => e.supersetGroup)).toEqual([null, null]);
    expect(names()).toEqual(["A", "B"]);
  });
});

describe("10.8 AC3 — three quick Move-down taps", () => {
  it("three redraws at once, PATCHes in order and one at a time, one re-read after the drain", async () => {
    const { fake, user } = await setup([ex("A"), ex("B"), ex("C"), ex("D")]);
    const hold = holdPatches();
    await openOptions(user, "A");
    const reads = activeReads(fake);
    await user.click(moveButton("A", "down"));
    await user.click(moveButton("A", "down"));
    await user.click(moveButton("A", "down"));

    await waitFor(() => expect(names()).toEqual(["B", "C", "D", "A"]));
    expect(hold.seen.sent).toBe(1); // the second waits for the first
    expect(patches(fake)).toEqual([]);

    hold.open();
    await drained();
    expect(patches(fake)).toEqual([
      ["A", { position: 1 }],
      ["A", { position: 2 }],
      ["A", { position: 3 }],
    ]);
    expect(hold.seen.most).toBe(1);
    expect(activeReads(fake) - reads).toBe(1);
    expect(names()).toEqual(["B", "C", "D", "A"]);
    expect(storedOrder(fake)).toEqual(["B", "C", "D", "A"]);
    expect(observability.track.mock.calls.filter(([event]) => event === "exercise_moved")).toHaveLength(3);
  });
});

describe("10.8 AC4, minor 837 — a failure on the second of three queued moves", () => {
  it("minor 837: the third is never sent, the list shows the server's state, the move banner has no Try again", async () => {
    const { fake, user } = await setup([ex("A"), ex("B"), ex("C"), ex("D")]);
    const hold = holdPatches();
    fake.failNext({ method: "PATCH", path: /workout-exercises/ }, () => problemResponse(500, "about:blank"), 1, 1);
    await openOptions(user, "A");
    await user.click(moveButton("A", "down"));
    await user.click(moveButton("A", "down"));
    await user.click(moveButton("A", "down"));
    await waitFor(() => expect(names()).toEqual(["B", "C", "D", "A"]));

    hold.open();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't move that exercise — try again");
    expect(within(alert).queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    expect(hold.seen.sent).toBe(2);
    expect(storedOrder(fake)).toEqual(["B", "A", "C", "D"]);
    await waitFor(() => expect(names()).toEqual(["B", "A", "C", "D"]));
    await drained();
    // 10.8 AC12: the move that saved is still counted.
    expect(observability.track.mock.calls.filter(([event]) => event === "exercise_moved")).toHaveLength(1);
  });
});

describe("#399 — a Move whose PATCH never answers unlocks the workout after the limit", () => {
  it("at REGROUP_SAVE_LIMIT_MS the move fails as a timeout: the list is put back, the banner offers Try again, and the structure controls come back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    let hold: ReturnType<typeof holdPatches> | undefined;
    try {
      const { user } = await setup([withSet("A"), ex("B"), ex("C")]);
      hold = holdPatches(); // after setup, whose own handlers would otherwise answer first
      await openOptions(user, "B");
      await user.click(moveButton("B", "down"));
      await waitFor(() => expect(names()).toEqual(["A", "C", "B"]));
      expect(finishButton()).toBeDisabled();

      await act(() => vi.advanceTimersByTimeAsync(REGROUP_SAVE_LIMIT_MS));

      // Minor 1058: the phone is online, so the banner says the save took too long, with no made-up request id (1059).
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("That took too long. Try again.");
      expect(alert).not.toHaveTextContent("Request ID");
      expect(within(alert).getByRole("button", { name: "Try again" })).toBeInTheDocument();
      await waitFor(() => expect(names()).toEqual(["A", "B", "C"]));
      await drained();
      expect(finishButton()).toBeEnabled();
      expect(changeTimeButton()).toBeEnabled();
      expect(within(card("B")).getByRole("button", { name: "Remove exercise" })).toBeEnabled();
      expect(document.querySelector("[aria-busy='true']")).toBeNull();
    } finally {
      hold?.open();
      vi.useRealTimers();
    }
  });

  // minor 1072: offline at the limit, back online before the banner is read: the banner still says offline.
  it("1058 — a Move that times out while the phone is offline keeps the offline text", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    let hold: ReturnType<typeof holdPatches> | undefined;
    try {
      const { user } = await setup([withSet("A"), ex("B"), ex("C")]);
      hold = holdPatches();
      await openOptions(user, "B");
      await user.click(moveButton("B", "down"));
      await waitFor(() => expect(names()).toEqual(["A", "C", "B"]));
      onlineManager.setOnline(false); // the signal drops while the PATCH hangs

      await act(() => vi.advanceTimersByTimeAsync(REGROUP_SAVE_LIMIT_MS));
      act(() => onlineManager.setOnline(true)); // minor 1072: back before the banner is read

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("You're offline — try again when you have signal");
      await waitFor(() => expect(names()).toEqual(["A", "B", "C"]));
      await drained();
    } finally {
      hold?.open();
      onlineManager.setOnline(true);
      vi.useRealTimers();
    }
  });
});

describe("#399 — when the re-read after the timeout hangs too, the workout still unlocks (final review)", () => {
  it("a PATCH and the GET /active after it that never answer: at twice the limit the banner shows and the controls come back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    let hold: ReturnType<typeof holdPatches> | undefined;
    const reads = deferred<void>();
    try {
      const { user } = await setup([withSet("A"), ex("B"), ex("C")]);
      hold = holdPatches();
      server.use(
        http.get(`${API_BASE_URL}/v1/workouts/active`, async () => {
          await reads.promise;
          return undefined;
        }),
      );
      await openOptions(user, "B");
      await user.click(moveButton("B", "down"));
      await waitFor(() => expect(names()).toEqual(["A", "C", "B"]));

      await act(() => vi.advanceTimersByTimeAsync(REGROUP_SAVE_LIMIT_MS)); // the PATCH times out; its re-read hangs
      await waitFor(() => expect(names()).toEqual(["A", "B", "C"]));
      expect(finishButton()).toBeDisabled();

      await act(() => vi.advanceTimersByTimeAsync(REGROUP_SAVE_LIMIT_MS)); // the stop step's limit
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("That took too long. Try again.");
      await drained();
      expect(finishButton()).toBeEnabled();
      expect(changeTimeButton()).toBeEnabled();
    } finally {
      reads.resolve();
      hold?.open();
      vi.useRealTimers();
    }
  });
});

describe("minor 1071 — a Superset that times out says to check the order, with no Try again", () => {
  it("minor 1071: at REGROUP_SAVE_LIMIT_MS the banner says to check the order, offers no Try again, and the list is put back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    let hold: ReturnType<typeof holdPatches> | undefined;
    try {
      const { user } = await setup([ex("A"), ex("B")]);
      hold = holdPatches();
      await showLinks(user);
      await user.click(linkToggle("A", "B"));
      await waitFor(() => expect(names()).toEqual(["A, superset 1", "B, superset 1"]));

      await act(() => vi.advanceTimersByTimeAsync(REGROUP_SAVE_LIMIT_MS));

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("That took too long. Check the order, then tap again.");
      expect(within(alert).queryByRole("button", { name: "Try again" })).toBeNull();
      await waitFor(() => expect(names()).toEqual(["A", "B"]));
      await drained();
    } finally {
      hold?.open();
      vi.useRealTimers();
    }
  });
});

describe("10.8 AC5 — a lone plain move that fails keeps 06.1's copy and Try again", () => {
  it("Try again re-sends the same position", async () => {
    const { fake, user } = await setup([ex("A"), ex("B"), ex("C")]);
    fake.failNext({ method: "PATCH", path: /workout-exercises/ }, () => problemResponse(500, "about:blank"));
    await openOptions(user, "B");
    await user.click(moveButton("B", "up"));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't move that exercise — try again");
    await waitFor(() => expect(names()).toEqual(["A", "B", "C"])); // taken back off the screen
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(patches(fake)).toHaveLength(2));
    expect(patches(fake).map(([, body]) => body)).toEqual([{ position: 0 }, { position: 0 }]);
    await waitFor(() => expect(names()).toEqual(["B", "A", "C"]));
  });
});

describe("10.8 AC13 — Try again for a lone move that fails after an earlier change saved", () => {
  it("the second of two queued moves fails with nothing behind it: 06.1's copy and Try again", async () => {
    const { fake, user } = await setup([ex("A"), ex("B"), ex("C"), ex("D")]);
    const hold = holdPatches();
    fake.failNext({ method: "PATCH", path: /workout-exercises/ }, () => problemResponse(500, "about:blank"), 1, 1);
    await openOptions(user, "A");
    await user.click(moveButton("A", "down"));
    await user.click(moveButton("A", "down"));
    hold.open();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't move that exercise — try again");
    await waitFor(() => expect(names()).toEqual(["B", "A", "C", "D"]));
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(storedOrder(fake)).toEqual(["B", "C", "A", "D"]));
    expect(patches(fake).map(([, body]) => body)).toEqual([{ position: 1 }, { position: 2 }, { position: 2 }]);
    await waitFor(() => expect(names()).toEqual(["B", "C", "A", "D"]));
  });
});

describe("10.8 AC6 — offline", () => {
  it("no redraw, no PATCH, the offline banner at once", async () => {
    const { fake, user } = await setup([ex("A"), ex("B"), ex("C")]);
    const hold = holdPatches();
    await openOptions(user, "B");
    onlineManager.setOnline(false);
    fake.setOffline(true);
    await user.click(moveButton("B", "down"));

    expect(await screen.findByRole("alert")).toHaveTextContent("You're offline — try again when you have signal");
    expect(names()).toEqual(["A", "B", "C"]);
    expect(hold.seen.sent).toBe(0);
    expect(moveButton("B", "down")).toBeEnabled();
  });

  it("the browser says online but the network is down: the card moves, snaps back, and the offline banner shows", async () => {
    const { fake, user } = await setup([ex("A"), ex("B"), ex("C")]);
    await openOptions(user, "B");
    fake.setOffline(true);
    await user.click(moveButton("B", "down"));

    expect(await screen.findByRole("alert")).toHaveTextContent("You're offline — try again when you have signal");
    await waitFor(() => expect(names()).toEqual(["A", "B", "C"]));
    await waitFor(() => expect(moveButton("B", "down")).toBeEnabled());
  });
});

describe("10.8 AC7 — no read redraws the list while the queue saves", () => {
  it("a window focus and a set logged on another exercise leave the redrawn order; one re-read lands after the drain", async () => {
    const { fake, user } = await setup([withSet("A"), ex("B"), ex("C")]);
    const hold = holdPatches();
    await openOptions(user, "B");
    const reads = activeReads(fake);
    await user.click(moveButton("B", "down"));
    await waitFor(() => expect(names()).toEqual(["A", "C", "B"]));

    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await new Promise((resolve) => setTimeout(resolve, 20)); // not quiet(): the move's PATCH is held open
    expect(names()).toEqual(["A", "C", "B"]);
    expect(activeReads(fake) - reads).toBe(0); // the focus read waits for the queue

    await makeCurrent(user, "A");
    await user.click(logButton("A"));
    await waitFor(() => expect(fake.requests.some((r) => r.method === "POST" && r.path.endsWith("/sets"))).toBe(true));
    expect(names()).toEqual(["A", "C", "B"]);

    hold.open();
    await drained();
    expect(names()).toEqual(["A", "C", "B"]);
    expect(storedOrder(fake)).toEqual(["A", "C", "B"]);
    expect(fake.state.active!.exercises[0]!.sets).toHaveLength(2);
  });

  it("a set logged on the moving exercise shows on the moved card, and the order holds through the drain", async () => {
    const { fake, user } = await setup([ex("A"), withSet("B"), ex("C")]);
    const hold = holdPatches();
    await openOptions(user, "B");
    await user.click(moveButton("B", "down"));
    await waitFor(() => expect(names()).toEqual(["A", "C", "B"]));

    await user.click(logButton("B"));
    await waitFor(() => expect(fake.requests.some((r) => r.method === "POST" && r.path.endsWith("/sets"))).toBe(true));
    expect(names()).toEqual(["A", "C", "B"]);

    hold.open();
    await drained();
    expect(names()).toEqual(["A", "C", "B"]);
    const moved = fake.state.active!.exercises.find((e) => e.exerciseNameSnapshot === "B")!;
    expect(moved.position).toBe(2);
    expect(moved.sets).toHaveLength(2);
  });
});

describe("10.8 AC8 — while the queue saves, only Move and Superset stay live", () => {
  it("Move and the link toggles are enabled; Remove, Add exercise, Add section, Change time and Finish are disabled until the drain", async () => {
    const { user } = await setup([withSet("A"), ex("B"), ex("C"), ex("D")]);
    const hold = holdPatches();
    await openOptions(user, "B");
    await user.click(moveButton("B", "down"));
    await waitFor(() => expect(names()).toEqual(["A", "C", "B", "D"]));

    expect(moveButton("B", "up")).toBeEnabled();
    expect(moveButton("B", "down")).toBeEnabled();
    expect(linkToggle("C", "B")).toBeEnabled();
    expect(linkToggle("B", "D")).toBeEnabled();
    expect(moveButton("B", "down").closest("[aria-busy='true']")).not.toBeNull();
    expect(within(card("B")).getByRole("button", { name: "Remove exercise" })).toBeDisabled();
    expect(addExercise()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add section" })).toBeDisabled();
    expect(changeTimeButton()).toBeDisabled();
    expect(finishButton()).toBeDisabled();

    hold.open();
    await drained();
    expect(within(card("B")).getByRole("button", { name: "Remove exercise" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Add section" })).toBeEnabled();
    expect(changeTimeButton()).toBeEnabled();
    expect(finishButton()).toBeEnabled();
    expect(document.querySelector("[aria-busy='true']")).toBeNull();
  });
});

describe("10.8 AC10 — focus stays on the tapped button of the moved card", () => {
  it("after Move down the same card's Move down button still has focus", async () => {
    const { user } = await setup([ex("A"), ex("B"), ex("C"), ex("D")]);
    const hold = holdPatches();
    await openOptions(user, "B");
    await user.click(moveButton("B", "down"));
    await waitFor(() => expect(names()).toEqual(["A", "C", "B", "D"]));
    expect(moveButton("B", "down")).toHaveFocus();
    hold.open();
    await drained();
    expect(moveButton("B", "down")).toHaveFocus();
  });
});

describe("10.8 AC11 — leaving the screen mid-queue and coming back joins the queue", () => {
  it("the redrawn order shows, the screen is still locked, and a new Move tap queues behind the old one", async () => {
    const { fake, user } = await setup([ex("A"), ex("B"), ex("C"), ex("D")]);
    const hold = holdPatches();
    await openOptions(user, "B");
    await user.click(moveButton("B", "down"));
    await waitFor(() => expect(names()).toEqual(["A", "C", "B", "D"]));

    const nav = () => within(screen.getByRole("navigation", { name: "Primary" }));
    await user.click(nav().getByRole("link", { name: "History" }));
    await screen.findByRole("heading", { name: "History" });
    await user.click(nav().getByRole("link", { name: "Workouts" }));
    await screen.findByRole("heading", { name: "Workout" });

    expect(names()).toEqual(["A", "C", "B", "D"]);
    expect(addExercise()).toBeDisabled();
    await openOptions(user, "B");
    await user.click(moveButton("B", "down"));
    await waitFor(() => expect(names()).toEqual(["A", "C", "D", "B"]));
    expect(hold.seen.sent).toBe(1);

    hold.open();
    await drained();
    expect(patches(fake)).toEqual([
      ["B", { position: 2 }],
      ["B", { position: 3 }],
    ]);
    expect(names()).toEqual(["A", "C", "D", "B"]);
    expect(storedOrder(fake)).toEqual(["A", "C", "D", "B"]);
  });
});

describe("minor 1060 — a parked failure across screens (#413, #399)", () => {
  const nav = () => within(screen.getByRole("navigation", { name: "Primary" }));
  const toHistory = async (user: User) => {
    await user.click(nav().getByRole("link", { name: "History" }));
    await screen.findByRole("heading", { name: "History" });
  };
  const toWorkouts = async (user: User) => {
    await user.click(nav().getByRole("link", { name: "Workouts" }));
    await screen.findByRole("heading", { name: "Workout" });
  };

  it("minor 1060: a failure parked on one workout isn't shown on the next workout's screen", async () => {
    const { fake, user, queryClient } = await setup([ex("A"), ex("B"), ex("C")]);
    const hold = holdPatches();
    fake.failNext({ method: "PATCH", path: /workout-exercises/ }, () => problemResponse(500, "about:blank"));
    await openOptions(user, "B");
    await user.click(moveButton("B", "down"));
    await waitFor(() => expect(names()).toEqual(["A", "C", "B"]));
    await toHistory(user);

    fake.state.active = makeWorkoutDetail({ exercises: [ex("D"), ex("E")] }); // another workout
    hold.open();
    await waitFor(() => expect(regroupQueueFor(queryClient, WORKOUT_KEYS.active).parked()).not.toBeNull());
    // Note 6: the new workout is cached before its screen mounts.
    await act(() => queryClient.refetchQueries({ queryKey: WORKOUT_KEYS.active, type: "all" }));

    await toWorkouts(user);
    await waitFor(() => expect(names()).toEqual(["D", "E"]));
    await quiet();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(regroupQueueFor(queryClient, WORKOUT_KEYS.active).parked()).toBeNull(); // claimed and dropped
  });

  it("minor 1131: a Move parked on A, claimed on cached A, then the read lands B: no move banner and no Try again", async () => {
    const { fake, user, queryClient } = await setup([ex("A"), ex("B"), ex("C")]);
    const hold = holdPatches();
    fake.failNext({ method: "PATCH", path: /workout-exercises/ }, () => problemResponse(500, "about:blank"));
    await openOptions(user, "B");
    await user.click(moveButton("B", "down"));
    await waitFor(() => expect(names()).toEqual(["A", "C", "B"]));
    await toHistory(user);

    hold.open();
    await waitFor(() => expect(regroupQueueFor(queryClient, WORKOUT_KEYS.active).parked()).not.toBeNull());
    // The stop's re-read left A cached; the server now has another workout, which the screen's own read brings.
    fake.state.active = makeWorkoutDetail({ exercises: [ex("D"), ex("E")] });

    await toWorkouts(user);
    await waitFor(() => expect(names()).toEqual(["D", "E"]));

    expect(screen.queryByText(EDIT_COPY.retry["move-exercise"])).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("Review Focus 4: a banner survives its workout's next read", async () => {
    const { fake, user, queryClient } = await setup([ex("A"), ex("B"), ex("C")]);
    fake.failNext({ method: "PATCH", path: /workout-exercises/ }, () => problemResponse(500, "about:blank"));
    await openOptions(user, "B");
    await user.click(moveButton("B", "down"));
    expect(await screen.findByText(EDIT_COPY.retry["move-exercise"])).toBeInTheDocument();

    fake.state.active = { ...fake.state.active!, notes: "Felt strong" }; // a changed copy, so the read lands a new object
    await act(() => queryClient.refetchQueries({ queryKey: WORKOUT_KEYS.active, type: "all" })); // same id

    expect(screen.getByText(EDIT_COPY.retry["move-exercise"])).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("minors 1060, 1073: leave during a held PATCH, come back after the limit: the parked timeout shows, with no Request ID", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    let hold: ReturnType<typeof holdPatches> | undefined;
    try {
      const { user } = await setup([withSet("A"), ex("B"), ex("C")]);
      hold = holdPatches();
      await openOptions(user, "B");
      await user.click(moveButton("B", "down"));
      await waitFor(() => expect(names()).toEqual(["A", "C", "B"]));

      await toHistory(user);
      await act(() => vi.advanceTimersByTimeAsync(REGROUP_SAVE_LIMIT_MS));
      await toWorkouts(user);

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(/That took too long/);
      expect(alert).not.toHaveTextContent("Request ID");
      await waitFor(() => expect(names()).toEqual(["A", "B", "C"]));
      await drained();
    } finally {
      hold?.open();
      vi.useRealTimers();
    }
  });
});

describe("10.8 AC3 — two taps back to back plan from the first redraw", () => {
  it("the card moves two places, with consecutive positions", async () => {
    const { fake, user } = await setup([ex("A"), ex("B"), ex("C"), ex("D")]);
    await openOptions(user, "B");
    await user.click(moveButton("B", "down"));
    await user.click(moveButton("B", "down"));
    await drained();
    expect(patches(fake)).toEqual([
      ["B", { position: 2 }],
      ["B", { position: 3 }],
    ]);
    expect(names()).toEqual(["A", "C", "D", "B"]);
  });
});

describe("10.8 AC4 — the workout finished elsewhere mid-queue", () => {
  it("a 409 workout-finished on the first PATCH with a second queued: one PATCH sent, and Start a workout shows", async () => {
    const { fake, user } = await setup([ex("A"), ex("B"), ex("C")]);
    const hold = holdPatches();
    fake.failNext({ method: "PATCH", path: /workout-exercises/ }, () => problemResponse(409, "workout-finished"));
    await openOptions(user, "A");
    await user.click(moveButton("A", "down"));
    await user.click(moveButton("A", "down"));
    fake.state.active = null;
    hold.open();

    expect(await screen.findByRole("heading", { name: "Start a workout" })).toBeInTheDocument();
    expect(hold.seen.sent).toBe(1);
  });
});

describe("10.8 AC3 — two taps handled before the screen redraws (final review M1)", () => {
  it("the second tap plans from the cache as the first left it, not from the slots last drawn", async () => {
    const { fake, user } = await setup([ex("A"), ex("B"), ex("C"), ex("D")]);
    await openOptions(user, "B");
    const button = moveButton("B", "down");
    // Two clicks in one task: the query's observers are told on a timer, so nothing re-renders between them.
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    await drained();
    expect(patches(fake)).toEqual([
      ["B", { position: 2 }],
      ["B", { position: 3 }],
    ]);
    expect(names()).toEqual(["A", "C", "D", "B"]);
  });
});

describe("10.8 AC11 — a change that fails after the lifter left and came back still says so (code review)", () => {
  it("the screen that joined the queue raises the move banner with Try again", async () => {
    const { fake, user } = await setup([ex("A"), ex("B"), ex("C")]);
    const hold = holdPatches();
    fake.failNext({ method: "PATCH", path: /workout-exercises/ }, () => problemResponse(500, "about:blank"));
    await openOptions(user, "B");
    await user.click(moveButton("B", "down"));
    await waitFor(() => expect(names()).toEqual(["A", "C", "B"]));

    const nav = () => within(screen.getByRole("navigation", { name: "Primary" }));
    await user.click(nav().getByRole("link", { name: "History" }));
    await screen.findByRole("heading", { name: "History" });
    await user.click(nav().getByRole("link", { name: "Workouts" }));
    await screen.findByRole("heading", { name: "Workout" });
    hold.open();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't move that exercise — try again");
    await waitFor(() => expect(names()).toEqual(["A", "B", "C"]));
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(storedOrder(fake)).toEqual(["A", "C", "B"]));
    await waitFor(() => expect(names()).toEqual(["A", "C", "B"]));
  });
});

describe("10.8 AC5 — Try again tapped while offline keeps its Try again (code review)", () => {
  it("the offline banner still offers the same re-send", async () => {
    const { fake, user } = await setup([ex("A"), ex("B"), ex("C")]);
    fake.failNext({ method: "PATCH", path: /workout-exercises/ }, () => problemResponse(500, "about:blank"));
    await openOptions(user, "B");
    await user.click(moveButton("B", "up"));
    const first = await screen.findByRole("alert");
    onlineManager.setOnline(false);
    await user.click(within(first).getByRole("button", { name: "Try again" }));

    const offline = await screen.findByRole("alert");
    expect(offline).toHaveTextContent("You're offline — try again when you have signal");
    onlineManager.setOnline(true);
    await user.click(within(offline).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(storedOrder(fake)).toEqual(["B", "A", "C"]));
    expect(patches(fake).map(([, body]) => body)).toEqual([{ position: 0 }, { position: 0 }]);
  });
});

describe("minor 835 — a move in a second section redraws at once (10.8 AC1)", () => {
  it("minor 835: Move down on the second section's first card shows the new order while the PATCH is held, and the PATCH carries the absolute position", async () => {
    const inSection = (name: string, sectionIndex: number) => ex(name, null, { sectionIndex });
    const { fake, user } = await startLiveSession(auth, {
      detail: {
        sections: [{ name: "One" }, { name: "Two" }],
        exercises: [inSection("A", 0), inSection("B", 0), inSection("C", 0), inSection("D", 1), inSection("E", 1), inSection("F", 1)],
      },
    });
    const hold = holdPatches();
    await openOptions(user, "D");
    await user.click(moveButton("D", "down"));

    await waitFor(() => expect(names()).toEqual(["A", "B", "C", "E", "D", "F"]));
    await waitFor(() => expect(hold.seen.sent).toBe(1)); // minor 1256
    expect(patches(fake)).toEqual([]);

    hold.open();
    await drained();
    expect(patches(fake)).toEqual([["D", { position: 4 }]]); // the first section's 3, plus 1
    expect(storedOrder(fake)).toEqual(["A", "B", "C", "E", "D", "F"]);
  });
});
