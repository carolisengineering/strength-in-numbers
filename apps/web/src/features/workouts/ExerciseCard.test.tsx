import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { MODALITY_VALUES, type Modality } from "@sin/core";
import { screen, waitFor, within } from "@testing-library/react";
import { chooseSegmentValue, segmentChoice, segmented, segmentOptions } from "../../test/controls";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  state: {
    isLoading: false,
    isAuthenticated: true,
    error: undefined as Error | undefined,
    loginWithRedirect: vi.fn(),
    logout: vi.fn(),
    getAccessTokenSilently: vi.fn(),
  },
}));
vi.mock("@auth0/auth0-react", () => ({ useAuth0: () => auth.state }));

const observability = vi.hoisted(() => ({ track: vi.fn(), reportError: vi.fn() }));
vi.mock("../../observability/track", () => ({ track: observability.track }));
vi.mock("../../observability/reportError", () => ({ reportError: observability.reportError }));

import { API_BASE_URL } from "../../test/catalogHarness";
import { server } from "../../test/msw/server";
import { makeSet, makeWorkoutDetail, type ExerciseSpec } from "../../test/workoutFixtures";
import { withoutHarnessHooks } from "../../test/markup";
import { createWorkoutFake, problemResponse } from "../../test/workoutFake";
import { cleanupApp, deferred, prepareApp, renderApp } from "../../test/workoutHarness";
import { card, logButton, makeCurrent, openSetOptions, restBetweenSets } from "../../test/sessionHelpers";

afterEach(() => {
  observability.track.mockReset();
  cleanupApp();
});

async function setup(exercises: ExerciseSpec[], unitPreference: "kg" | "lb" = "kg") {
  const fake = createWorkoutFake({ active: makeWorkoutDetail({ exercises }) });
  prepareApp({ auth, fake, unitPreference });
  const app = renderApp("/app/workouts");
  await screen.findByRole("heading", { name: "Workout" });
  return { fake, ...app };
}

const setPosts = (fake: ReturnType<typeof createWorkoutFake>) =>
  fake.requests.filter((r) => r.method === "POST" && r.path.endsWith("/sets"));
const activeReads = (fake: ReturnType<typeof createWorkoutFake>) =>
  fake.requests.filter((r) => r.method === "GET" && r.path === "/v1/workouts/active").length;

// The legacy five; the new types' entry fields are Spec 18.1's (05.3 Phase A ships no entry UI for them).
const FIELDS: Partial<Record<Modality, { shown: string[]; hidden: string[]; units: string[] }>> = {
  weight_reps: { shown: ["Weight", "Reps"], hidden: ["Added weight", "Minutes", "Seconds", "Distance"], units: ["Weight unit"] },
  bodyweight_reps: { shown: ["Reps"], hidden: ["Weight", "Added weight", "Minutes", "Seconds", "Distance"], units: [] },
  weighted_bodyweight: { shown: ["Added weight", "Reps"], hidden: ["Weight", "Minutes", "Seconds", "Distance"], units: ["Weight unit"] },
  duration: { shown: ["Minutes", "Seconds"], hidden: ["Weight", "Added weight", "Reps", "Distance"], units: [] },
  distance_duration: { shown: ["Distance", "Minutes", "Seconds"], hidden: ["Weight", "Added weight", "Reps"], units: ["Distance unit"] },
};

/** The edit screen of a finished workout holding `exercises` (Spec 18.0): every card is full there. */
async function setupEdit(exercises: ExerciseSpec[]) {
  const workout = makeWorkoutDetail({ endedAt: "2026-10-02T11:00:00.000Z", exercises });
  const fake = createWorkoutFake({ finished: [workout] });
  prepareApp({ auth, fake });
  const app = renderApp(`/app/history/${workout.id}/edit`);
  await screen.findByRole("heading", { level: 1, name: "Edit workout" });
  return { fake, ...app };
}

// Spec 17.7 AC21 moves the type line off the live card; the edit screen keeps it, so 18.1 AC2 is checked there.
describe("18.1 AC2 — the card's type line", () => {
  it("a weight_distance exercise reads Weight + distance (edit screen)", async () => {
    await setupEdit([{ modality: "weight_distance", name: "Farmer Carry" }]);
    expect(within(card("Farmer Carry")).getByText("Weight + distance")).toBeInTheDocument();
  });
});

// Spec 17.7 AC21 (D7): the panel's fields already say what is logged, so the live card drops its type line.
describe("17.7 AC21 — no type line while logging", () => {
  it("a live current card has no 'Weight × reps'; a collapsed row reads as before", async () => {
    await setup([{ modality: "weight_reps", name: "A" }, { modality: "weight_distance", name: "B" }]);
    expect(within(card("A")).queryByText("Weight × reps")).toBeNull();
    expect(card("A").querySelector("[class*='modality']")).toBeNull();
    expect(within(card("B")).getByRole("button", { name: "B, no sets yet" })).toHaveTextContent(/^B · no sets yet$/);
    expect(within(card("B")).queryByText("Weight + distance")).toBeNull();
  });

  it("the edit screen's card keeps it", async () => {
    await setupEdit([{ modality: "weight_reps", name: "A", sets: [makeSet({ setNumber: 1 })] }]);
    expect(within(card("A")).getByText("Weight × reps")).toBeInTheDocument();
  });
});

describe("AC21 — entry row fields per modality", () => {
  it.each(Object.keys(FIELDS) as Modality[])("%s shows exactly its measures and no forbidden one", async (modality) => {
    const { user } = await setup([{ modality, name: "X" }]);
    await openSetOptions(user, card("X"));
    const row = within(card("X"));

    for (const label of FIELDS[modality]!.shown) expect(row.getByLabelText(label)).toBeInTheDocument();
    for (const label of FIELDS[modality]!.units) expect(segmented(label, row)).toBeInTheDocument();
    for (const label of FIELDS[modality]!.hidden) expect(row.queryByLabelText(label)).not.toBeInTheDocument();
    if (FIELDS[modality]!.units.length === 0) expect(row.queryByRole("group", { name: /unit/ })).not.toBeInTheDocument();
  });

  it.each(MODALITY_VALUES)("%s also offers Set type (default Working); no RPE, no More (17.1 AC1)", async (modality) => {
    const { user } = await setup([{ modality, name: "X" }]);
    await openSetOptions(user, card("X"));
    const row = within(card("X"));

    expect(segmentChoice("Set type", row)).toBe("working");
    expect(row.queryByLabelText(/RPE/)).not.toBeInTheDocument();
    // 17.1 AC1 forbade an RPE "More" disclosure; Spec 17.7's More is the set-options button, and it holds no RPE.
    for (const more of row.queryAllByText(/^More$/)) expect(more.closest("button")).toHaveAccessibleName(/^More set options for /);
    expect(card("X").querySelector("details, summary")).toBeNull();
  });

  it("numeric inputs are text inputs with a numeric keypad, never type=number", async () => {
    await setup([{ modality: "distance_duration", name: "X" }]);
    const row = within(card("X"));

    expect(row.getByLabelText("Distance")).toHaveAttribute("inputmode", "decimal");
    expect(row.getByLabelText("Minutes")).toHaveAttribute("inputmode", "numeric");
    expect(row.getByLabelText("Seconds")).toHaveAttribute("inputmode", "numeric");
    for (const input of card("X").querySelectorAll("input")) expect(input).toHaveAttribute("type", "text");
  });

  it("units default from the profile: kg → kg / km", async () => {
    const { user } = await setup([{ modality: "weight_reps", name: "X" }, { modality: "distance_duration", name: "Y" }], "kg");
    await openSetOptions(user, card("X"));
    expect(segmentChoice("Weight unit", within(card("X")))).toBe("kg");
    await makeCurrent(user, "Y");
    await openSetOptions(user, card("Y"));
    expect(segmentChoice("Distance unit", within(card("Y")))).toBe("km");
  });

  it("units default from the profile: lb → lb / mi", async () => {
    const { user } = await setup([{ modality: "weight_reps", name: "X" }, { modality: "distance_duration", name: "Y" }], "lb");
    await openSetOptions(user, card("X"));
    expect(segmentChoice("Weight unit", within(card("X")))).toBe("lb");
    await makeCurrent(user, "Y");
    await openSetOptions(user, card("Y"));
    expect(segmentChoice("Distance unit", within(card("Y")))).toBe("mi");
  });

  it("Failure shows the log-0-reps hint", async () => {
    const { user } = await setup([{ modality: "weight_reps", name: "X" }]);
    await openSetOptions(user, card("X"));
    await chooseSegmentValue(user, "Set type", "failure", within(card("X")));
    expect(within(card("X")).getByText("Couldn't complete a rep? Log 0 reps.")).toBeInTheDocument();
  });

  it("17.7 AC6 — Set type offers the four types", async () => {
    const { user } = await setup([{ modality: "weight_reps", name: "X" }]);
    await openSetOptions(user, card("X"));
    expect(segmentOptions("Set type", card("X"))).toEqual(["Warm-up", "Working", "Drop", "Failure"]);
  });
});

describe("AC22 — prefill", () => {
  it("with no sets the inputs are empty", async () => {
    await setup([{ modality: "weight_reps", name: "X" }]);
    expect(within(card("X")).getByLabelText("Weight")).toHaveValue("");
    expect(within(card("X")).getByLabelText("Reps")).toHaveValue("");
  });

  it("with sets it starts from the last logged set (values and units), with the type reset to Working", async () => {
    const { user } = await setup([
      {
        modality: "weight_reps",
        name: "X",
        sets: [makeSet({ setNumber: 1, weight: 60, reps: 8 }), makeSet({ setNumber: 2, weight: 62.5, weightUnit: "lb", reps: 6, setType: "warmup" })],
      },
    ]);
    await openSetOptions(user, card("X"));
    const row = within(card("X"));
    expect(row.getByLabelText("Weight")).toHaveValue("62.5");
    expect(row.getByLabelText("Reps")).toHaveValue("6");
    expect(segmentChoice("Weight unit", row)).toBe("lb");
    expect(segmentChoice("Set type", row)).toBe("working");
  });

  it("after a log the values stay (copy-forward) and the next POST carries a fresh key", async () => {
    const { fake, user } = await setup([{ modality: "weight_reps", name: "X" }]);
    const row = within(card("X"));
    await user.type(row.getByLabelText("Weight"), "60");
    await user.type(row.getByLabelText("Reps"), "8");

    await user.click(logButton("X"));
    await within(card("X")).findByText(/60 kg × 8/);
    expect(row.getByLabelText("Weight")).toHaveValue("60");
    await restBetweenSets();
    await user.click(logButton("X"));
    await waitFor(() => expect(setPosts(fake)).toHaveLength(2));

    const keys = setPosts(fake).map((r) => (r.body as Record<string, unknown>)["clientGeneratedId"]);
    expect(keys[0]).not.toBe(keys[1]);
    expect(keys.every((k) => typeof k === "string")).toBe(true);
  });
});

describe("AC23 — Log set", () => {
  it("is disabled until the draft parses, and enabled once it does", async () => {
    const { user } = await setup([{ modality: "weight_reps", name: "X" }]);
    const row = within(card("X"));
    expect(logButton("X")).toHaveAttribute("aria-disabled", "true");

    await user.type(row.getByLabelText("Weight"), "60");
    expect(logButton("X")).toHaveAttribute("aria-disabled", "true");
    await user.type(row.getByLabelText("Reps"), "8");
    expect(logButton("X")).not.toHaveAttribute("aria-disabled");
    await user.clear(row.getByLabelText("Reps"));
    expect(logButton("X")).toHaveAttribute("aria-disabled", "true");
  });

  it("sends one POST with the parsed body, isComplete and the attempt key; the set appears; nothing refetches", async () => {
    const { fake, user } = await setup([{ modality: "weight_reps", name: "X" }]);
    const row = within(card("X"));
    await user.type(row.getByLabelText("Weight"), "52,5");
    await user.type(row.getByLabelText("Reps"), "8");
    const readsBefore = activeReads(fake);

    await user.click(logButton("X"));

    expect(await row.findByText("52.5 kg × 8")).toBeInTheDocument();
    expect(setPosts(fake)).toHaveLength(1);
    expect(setPosts(fake)[0]!.body).toEqual({
      setType: "working",
      weight: 52.5,
      weightUnit: "kg",
      reps: 8,
      isComplete: true,
      clientGeneratedId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(activeReads(fake)).toBe(readsBefore);
  });

  it("announces the logged set politely and leaves focus on the Log button", async () => {
    const { user } = await setup([{ modality: "weight_reps", name: "X" }]);
    const row = within(card("X"));
    await user.type(row.getByLabelText("Weight"), "60");
    await user.type(row.getByLabelText("Reps"), "8");

    await user.click(logButton("X"));

    await waitFor(() => expect(row.getByRole("status")).toHaveTextContent("Set 1 logged"));
    expect(logButton("X")).toHaveFocus();
  });

  it("a failed attempt (0 reps) with a weight logs", async () => {
    const { fake, user } = await setup([{ modality: "weight_reps", name: "X" }]);
    const row = within(card("X"));
    await openSetOptions(user, card("X"));
    await chooseSegmentValue(user, "Set type", "failure", row);
    await user.type(row.getByLabelText("Weight"), "100");
    await user.type(row.getByLabelText("Reps"), "0");

    await user.click(logButton("X"));

    expect(await row.findByText(/100 kg × 0 \(Failure\)/)).toBeInTheDocument();
    expect(setPosts(fake)[0]!.body).toMatchObject({ setType: "failure", reps: 0, weight: 100 });
  });

  it("a double tap logs one set (06.2: the write resolves at once, so a short guard stands in for the busy button)", async () => {
    const { fake, user } = await setup([{ modality: "weight_reps", name: "X" }]);
    const row = within(card("X"));
    await user.type(row.getByLabelText("Weight"), "60");
    await user.type(row.getByLabelText("Reps"), "8");

    await user.dblClick(logButton("X"));

    await waitFor(() => expect(setPosts(fake)).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(setPosts(fake)).toHaveLength(1);
    expect(row.getAllByRole("button", { name: /60 kg × 8/ })).toHaveLength(1);
  });

  it("values typed while the POST is in flight survive the response, and the next tap logs them (final review I3)", async () => {
    const { fake, user } = await setup([{ modality: "weight_reps", name: "X" }]);
    const exerciseRowId = fake.state.active!.exercises[0]!.id;
    const row = within(card("X"));
    await user.type(row.getByLabelText("Weight"), "60");
    await user.type(row.getByLabelText("Reps"), "8");
    const gate = deferred<void>();
    const bodies: Record<string, unknown>[] = [];
    server.use(
      http.post(`${API_BASE_URL}/v1/workout-exercises/:id/sets`, async ({ request }) => {
        bodies.push((await request.json()) as Record<string, unknown>);
        if (bodies.length === 1) await gate.promise;
        return HttpResponse.json(
          makeSet({ workoutExerciseId: exerciseRowId, setNumber: bodies.length, weight: bodies.length === 1 ? 60 : 65, reps: 8 }),
          { status: 201 },
        );
      }),
    );

    await user.click(logButton("X"));
    const weight = row.getByLabelText("Weight");
    await user.clear(weight);
    await user.type(weight, "65"); // the next set's weight, typed on a slow link before the response
    gate.resolve();
    await row.findByText("60 kg × 8");

    expect(weight).toHaveValue("65"); // not snapped back to the logged set's 60
    await user.click(logButton("X"));
    await row.findByText("65 kg × 8");
    expect(bodies[1]).toMatchObject({ weight: 65 });
    expect(bodies[1]!["clientGeneratedId"]).not.toBe(bodies[0]!["clientGeneratedId"]);
  });

  it("tapping again after a set is logged logs the same values again (the one-tap same-again set)", async () => {
    const { fake, user } = await setup([{ modality: "weight_reps", name: "X" }]);
    const row = within(card("X"));
    await user.type(row.getByLabelText("Weight"), "60");
    await user.type(row.getByLabelText("Reps"), "8");

    await user.click(logButton("X"));
    await waitFor(() => expect(row.getAllByText("60 kg × 8")).toHaveLength(1));
    await restBetweenSets();
    await user.click(logButton("X"));

    await waitFor(() => expect(row.getAllByText("60 kg × 8")).toHaveLength(2));
    expect(setPosts(fake)).toHaveLength(2);
  });

  it("logs a duration set from minutes and seconds", async () => {
    const { fake, user } = await setup([{ modality: "duration", name: "X" }]);
    const row = within(card("X"));
    await user.type(row.getByLabelText("Minutes"), "1");
    await user.type(row.getByLabelText("Seconds"), "30");

    await user.click(logButton("X"));

    expect(await row.findByText("1:30")).toBeInTheDocument();
    expect(setPosts(fake)[0]!.body).toMatchObject({ durationS: 90 });
  });

  it("track set_logged carries only modality, set type, edited and msToLog", async () => {
    const { user } = await setup([{ modality: "weight_reps", name: "X" }]);
    const row = within(card("X"));
    await user.type(row.getByLabelText("Weight"), "60");
    await user.type(row.getByLabelText("Reps"), "8");

    await user.click(logButton("X"));
    await row.findByText("60 kg × 8");

    const call = observability.track.mock.calls.find(([name]) => name === "set_logged")!;
    expect(Object.keys(call[1] as object).sort()).toEqual(["edited", "modality", "msToLog", "setType"]);
    expect(call[1]).toMatchObject({ modality: "weight_reps", setType: "working", edited: true });
  });
});

describe("17.8 AC18 — rows look tappable", () => {
  const rows = (name: string) => [...card(name).querySelectorAll<HTMLButtonElement>("ol button")];
  // The row's name without the icon: the icon is aria-hidden, so the name must be exactly the row's text.
  const expectPencilLast = (button: HTMLButtonElement) => {
    const icon = button.lastElementChild;
    expect(icon?.tagName.toLowerCase()).toBe("svg");
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(button.querySelectorAll("svg")).toHaveLength(1);
    expect(button).toHaveAccessibleName(button.textContent!.replace(/\s+/g, " ").trim());
  };

  it("live: each logged row is one button ending with a muted pencil; its name is unchanged", async () => {
    await setup([{ modality: "weight_reps", name: "X", sets: [makeSet({ setNumber: 1, weight: 60, reps: 8 }), makeSet({ setNumber: 2, weight: 60, reps: 7 })] }]);
    expect(rows("X")).toHaveLength(2);
    for (const button of rows("X")) expectPencilLast(button);
    expect(within(card("X")).getByRole("button", { name: /^1\s*60 kg × 8$/ })).toBeInTheDocument();
  });

  it("live: the pencil comes after a Couldn't save tag", async () => {
    const { fake, user } = await setup([{ modality: "weight_reps", name: "X" }]);
    await user.type(within(card("X")).getByLabelText("Weight"), "60");
    await user.type(within(card("X")).getByLabelText("Reps"), "8");
    fake.failNext({ method: "POST", path: /\/sets$/ }, () => problemResponse(422, "validation-error", { errors: [{ path: "weight", message: "Too heavy" }] }));
    await user.click(logButton("X"));
    const tag = await within(card("X")).findByText("Couldn't save");
    const button = tag.closest("button")!;
    expectPencilLast(button);
    expect(tag.nextElementSibling).toBe(button.lastElementChild);
  });

  it("edit: each logged row ends with the pencil too", async () => {
    await setupEdit([{ modality: "weight_reps", name: "X", sets: [makeSet({ setNumber: 1, weight: 60, reps: 8 })] }]);
    expect(rows("X")).toHaveLength(1);
    expectPencilLast(rows("X")[0]!);
  });

  it("the pencil is --color-muted, and a row keeps its 44 px height", () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "ExerciseCard.module.css"), "utf8");
    const rule = (selector: string) => css.slice(css.indexOf(`${selector} {`), css.indexOf("}", css.indexOf(`${selector} {`)));
    expect(rule(".setIcon")).toMatch(/color:\s*var\(--color-muted\)/);
    expect(rule(".set")).toMatch(/min-height:\s*var\(--tap-target-min\)/);
  });
});

describe("AC24 (06.2 AC14, 06.2 AC15) — Log set failures surface on the row", () => {
  async function filled() {
    const ctx = await setup([{ modality: "weight_reps", name: "X" }]);
    const row = within(card("X"));
    await ctx.user.type(row.getByLabelText("Weight"), "60");
    await ctx.user.type(row.getByLabelText("Reps"), "8");
    return { ...ctx, row };
  }

  it("422 logs the set, then marks it 'Couldn't save' with Edit; the entry row is ready for the next set", async () => {
    const { fake, user, row } = await filled();
    fake.failNext({ method: "POST", path: /\/sets$/ }, () =>
      problemResponse(422, "validation-error", { errors: [{ path: "weight", message: "Too heavy" }] }),
    );
    await user.click(logButton("X"));
    const failed = (await row.findByText("Couldn't save")).closest("li")!;
    expect(within(failed).getByRole("button", { name: /^Edit set / })).toBeInTheDocument();
    expect(row.getByLabelText("Weight")).toBeInTheDocument();
  });

  it.each([
    ["a network failure", () => HttpResponse.error()],
    ["a 5xx", () => problemResponse(500, "about:blank")],
  ])("%s leaves the row pending; Retry now resends with the same attempt key", async (_label, response) => {
    const { fake, user, row } = await filled();
    fake.failNext({ method: "POST", path: /\/sets$/ }, response);
    await user.click(logButton("X"));
    await waitFor(() => expect(setPosts(fake)).toHaveLength(1));
    expect(row.getByRole("button", { name: /60 kg × 8/ })).toHaveTextContent("Not saved yet");
    await user.click(await screen.findByRole("button", { name: "Retry now" }));
    await waitFor(() => expect(setPosts(fake)).toHaveLength(2));
    const [first, second] = setPosts(fake);
    expect((second!.body as Record<string, unknown>)["clientGeneratedId"]).toBe(
      (first!.body as Record<string, unknown>)["clientGeneratedId"],
    );
    await waitFor(() => expect(row.getByRole("button", { name: /60 kg × 8/ })).not.toHaveTextContent("Not saved yet"));
  });

  it("a 404 while the workout still exists fails the row and refetches once; no 'out of date' notice (final review I4)", async () => {
    const { fake, user, row } = await filled();
    // The exercise was removed on another device; the workout itself is fine.
    fake.failNext({ method: "POST", path: /\/sets$/ }, () => problemResponse(404, "not-found"));
    const before = activeReads(fake);
    await user.click(logButton("X"));
    expect(await row.findByText("Couldn't save")).toBeInTheDocument();
    await waitFor(() => expect(activeReads(fake) - before).toBe(1));
    expect(screen.queryByText(/out of date|already finished/)).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Workout" })).toBeInTheDocument();
  });

  it("409 workout-finished fails the row; the status line counts it", async () => {
    const { fake, user, row } = await filled();
    fake.failNext({ method: "POST", path: /\/sets$/ }, () => problemResponse(409, "workout-finished"));
    await user.click(logButton("X"));
    expect(await row.findByText("Couldn't save")).toBeInTheDocument();
    expect(screen.getByText("1 set couldn't be saved")).toBeInTheDocument();
  });
});

// `data-variant` is Button's test hook (minor 249), added after this baseline was recorded; so are Spec 17.14's
// screens-harness hooks.
const normalizeIds = (html: string) => withoutHarnessHooks(html.replace(/(«|:|_)r_?[0-9a-z]+(»|:|_)/g, "ID").replace(/ data-variant="[a-z]+"/g, ""));

describe("10.1 AC16 — an exercise with no targets or notes renders exactly today's markup", () => {
  it("snapshot of the pre-10.1 card", async () => {
    await setup([{ modality: "weight_reps", name: "Plain" }]);
    // Spec 10.3 AC32: the Note action is the one allowed difference on an active card.
    const card = screen.getByRole("article", { name: "Plain" }).cloneNode(true) as Element;
    card.querySelectorAll("[data-note-action]").forEach((node) => node.remove());
    // Spec 17.1 AC9: re-recorded for the collapsed rows.
    // Spec 17.1 AC18–AC23: re-recorded for the stepper panel.
    expect(normalizeIds(card.outerHTML)).toMatchInlineSnapshot(`"<article class="_card_19586c" aria-labelledby="ID"><header class="_header_19586c"><div class="_titles_19586c"><h2 class="_name_19586c" id="ID" tabindex="-1">Plain</h2></div><button aria-label="Options for Plain" aria-expanded="false" type="button" class="_button_241daf _secondary_241daf">Options</button></header><form class="ID63cf20" data-set-type="working" novalidate="" aria-label="Log a set of Plain"><div class="_labelRow_63cf20"><div class="_labelHead_63cf20"><p class="_exerciseName_63cf20" aria-hidden="true">Plain</p><div class="_restSlot_63cf20" data-rest-slot="true"></div></div><p class="_setLine_63cf20"><span>Set 1</span></p></div><div class="_fields_affedb"><div class="_measures_affedb _entryMeasures_affedb"><div role="group" aria-label="Weight · kg" class="_stepper_f37d01"><div class="_field_2e6e38"><label class="_label_2e6e38" for="ID-weight">Weight</label><div class="IDf37d01" data-stepper-row="true"><button aria-label="−2.5 kg, decrease weight for Plain" type="button" class="_button_241daf _secondary_241daf _step_f37d01" disabled="">−2.5</button><input id="ID-weight" class="_input_f37d01" inputmode="decimal" autocomplete="off" type="text" value=""><button aria-label="+2.5 kg, increase weight for Plain" type="button" class="_button_241daf _secondary_241daf _step_f37d01">+2.5</button></div><span class="_unit_f37d01" aria-hidden="true">kg</span></div></div><div role="group" class="_stepper_f37d01"><div class="_field_2e6e38"><label class="_label_2e6e38" for="ID-reps">Reps</label><div class="IDf37d01" data-stepper-row="true"><button aria-label="−1, decrease reps for Plain" type="button" class="_button_241daf _secondary_241daf _step_f37d01" disabled="">−1</button><input id="ID-reps" class="_input_f37d01" inputmode="numeric" autocomplete="off" type="text" value=""><button aria-label="+1, increase reps for Plain" type="button" class="_button_241daf _secondary_241daf _step_f37d01">+1</button></div><span class="_unit_f37d01" aria-hidden="true">&nbsp;</span></div></div></div><div class="_panelActions_affedb"><button aria-pressed="false" aria-label="Warm-up for Plain" type="button" class="_button_241daf _secondary_241daf _toggle_7dc154">Warm-up</button><button aria-expanded="false" aria-label="More set options for Plain" type="button" class="_button_241daf _secondary_241daf">More</button></div></div><p class="_visuallyHidden_63cf20" role="status"></p></form><dialog class="_sheet_6c9a5c" aria-labelledby="ID"></dialog></article>"`);
  });
});

describe("10.1 AC16 — target line and notes under the name", () => {
  it("shows the target line, then the notes as plain text, multi-line kept", async () => {
    await setup([
      {
        modality: "weight_reps",
        name: "Bench",
        targetSets: 4,
        targetRepsLow: 6,
        targetRepsHigh: 8,
        targetRpe: 8.5,
        restSeconds: 120,
        notes: "Pause the last rep\nElbows in",
      },
    ]);
    const bench = card("Bench");
    expect(within(bench).getByText("4 × 6–8 · 2:00")).toBeInTheDocument();
    expect(within(bench).queryByText(/RPE/)).toBeNull(); // targetRpe 8.5 is stored, never shown (17.1 AC4)
    const notes = within(bench).getByText(/Pause the last rep/);
    expect(notes.textContent).toBe("Pause the last rep\nElbows in");
    expect(notes.innerHTML).not.toContain("<");
    expect(notes.className).toMatch(/notes/);
  });
  it("omits empty notes; no set is prefilled and no progress count is shown", async () => {
    await setup([{ modality: "weight_reps", name: "Row", targetSets: 3, notes: "" }]);
    const row = card("Row");
    expect(within(row).getByText("3 sets")).toBeInTheDocument();
    expect(within(row).queryByText(/of 3/)).not.toBeInTheDocument();
    expect(row.querySelector("ol")).toBeNull();
    expect(within(row).getByLabelText("Reps")).toHaveValue("");
  });
});

describe("17.0 AC8 — warm-up sets are marked, not only muted", () => {
  it("marks a warm-up row with data-set-type, a hidden W, and keeps Warm-up in its name", async () => {
    await setup([
      { modality: "weight_reps", name: "X", sets: [makeSet({ setNumber: 1, weight: 40, reps: 8, setType: "warmup" }), makeSet({ setNumber: 2, weight: 60, reps: 5 })] },
    ]);
    // Not the panel's toggle ("Warm-up for X", Spec 17.7): the logged row.
    const warm = within(card("X")).getByRole("button", { name: /^(?!Warm-up for ).*Warm-up/ });
    expect(warm).toHaveAttribute("data-set-type", "warmup");
    const mark = warm.querySelector('[aria-hidden="true"]');
    expect(mark?.textContent).toBe("W");

    const working = within(card("X")).getByRole("button", { name: /60 kg × 5/ });
    expect(working).toHaveAttribute("data-set-type", "working");
    expect(working.textContent).not.toMatch(/^W/);
    expect([...working.querySelectorAll('[aria-hidden="true"]')].map((e) => e.textContent)).not.toContain("W");
  });
});
