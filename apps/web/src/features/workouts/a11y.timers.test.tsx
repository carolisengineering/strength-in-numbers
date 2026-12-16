// Workouts accessibility, timed sections: the timer group, Log result and their headings (refactor 2 PR 8a: split from a11y.test.tsx by area).
import { screen, waitFor, within } from "@testing-library/react";
import { chooseSegmentValue } from "../../test/controls";
import { afterEach, describe, expect, it } from "vitest";
import { makeSet, makeWorkoutDetail } from "../../test/workoutFixtures";
import { createWorkoutFake } from "../../test/workoutFake";
import { prepareApp, renderApp } from "../../test/workoutHarness";
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { expectNoAxeViolations } from "../../test/axe";
import { makeTimedSectionSummary, makeWorkoutSummary } from "../../test/workoutFixtures";
import { HistoryRow } from "../history/HistoryRow";
import { SessionSection } from "./SessionSectionHeading";
import { makeTimedSection } from "../../test/workoutFixtures";
import { fieldsFromTimer } from "../sectionTimer/timerFields";
import { TimerFields } from "../sectionTimer/TimerFieldGroup";
import { SyncStatus } from "./outbox/SyncStatus";
import { RESULT_COPY } from "./result/resultCopy";
import type { TimedSection } from "./result/resultDraft";
import { ResultSheet } from "./result/ResultSheet";
import { hasTapTarget } from "../../test/sourceScan";
import { auth } from "../../test/authStub";
import { css, registerA11ySetup } from "./a11y.shared";

registerA11ySetup();

describe("10.7 AC59 — workout timers, accessibly (Phase B)", () => {
  afterEach(() => document.documentElement.removeAttribute("data-theme"));
  const SET5 = { format: "set_timer", roundSeconds: 300, rounds: 5 } as const;
  const ROUNDS = [
    { round: 1, seconds: 221 },
    { round: 2, seconds: 218 },
  ];
  async function liveTimed() {
    const fake = createWorkoutFake({
      active: makeWorkoutDetail({
        sections: [{ name: "Main", notes: "Sprints", timer: SET5, roundTimes: ROUNDS }],
        exercises: [
          { modality: "weight_reps", name: "Thruster", sectionIndex: 0, supersetGroup: 1 },
          { modality: "weight_reps", name: "Pull-up", sectionIndex: 0, supersetGroup: 1 },
        ],
      }),
    });
    prepareApp({ auth, fake });
    const app = renderApp("/app/workouts");
    await screen.findByRole("heading", { name: "Workout" });
    return app;
  }

  it.each(["light", "dark"].flatMap((theme) => (["none", "set_timer", "amrap", "time_cap"] as const).map((format) => [theme, format] as const)))(
    "the workout section sheet's Timer group (%s, %s)",
    async (theme, format) => {
      document.documentElement.setAttribute("data-theme", theme);
      const { user } = await liveTimed();
      await user.click(screen.getByRole("button", { name: "Edit section Main" }));
      const dialog = screen.getByRole("dialog", { name: "Edit section" });
      await chooseSegmentValue(user, "Timer", format, within(dialog));
      for (const control of dialog.querySelectorAll("input, select, textarea")) expect(control).toHaveAccessibleName();
      await expectNoAxeViolations(dialog);
    },
  );

  it.each(["light", "dark"])("the timer confirm focuses Cancel and is axe-clean (%s)", async (theme) => {
    document.documentElement.setAttribute("data-theme", theme);
    const { user } = await liveTimed();
    await user.click(screen.getByRole("button", { name: "Edit section Main" }));
    const dialog = screen.getByRole("dialog", { name: "Edit section" });
    await chooseSegmentValue(user, "Timer", "amrap", within(dialog));
    await user.type(within(dialog).getByLabelText("Time limit"), "1200");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    const confirm = await screen.findByRole("dialog", { name: "Change Main's timer?" });
    await waitFor(() => expect(within(confirm).getByRole("button", { name: "Cancel" })).toHaveFocus());
    await expectNoAxeViolations(confirm);
  });

  it.each(["light", "dark"])("the timed heading with its plan, times line, Log result and cap line (%s)", async (theme) => {
    document.documentElement.setAttribute("data-theme", theme);
    const { container } = render(
      <SessionSection heading="Main" notes="Sprints" timing={{ timer: SET5, result: null, roundTimes: ROUNDS }} onLogResult={() => {}} capLine>
        <p>card</p>
      </SessionSection>,
    );
    expect(screen.getByRole("button", { name: "Log result for Main" })).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it.each(["light", "dark"])("the summary's timed heading (%s)", async (theme) => {
    document.documentElement.setAttribute("data-theme", theme);
    const d = makeWorkoutDetail({
      endedAt: "2026-10-02T11:00:00.000Z",
      sections: [{ name: "Main", timer: SET5, roundTimes: ROUNDS }],
      exercises: [{ modality: "weight_reps", name: "Thruster", sectionIndex: 0, sets: [makeSet({ setNumber: 1 })] }],
    });
    prepareApp({ auth, fake: createWorkoutFake({ finished: [d] }) });
    renderApp(`/app/history/${d.id}`);
    await screen.findByRole("heading", { name: "Workout summary" });
    await expectNoAxeViolations(screen.getByRole("region", { name: "Main" }));
  });

  it.each(["light", "dark"])("a History row with timed lines (%s)", async (theme) => {
    document.documentElement.setAttribute("data-theme", theme);
    const workout = makeWorkoutSummary({
      timedSections: [0, 1, 2].map((position) => makeTimedSectionSummary({ position, name: `S${position}`, roundTimes: ROUNDS })),
    });
    const { container } = render(
      <MemoryRouter>
        <HistoryRow workout={workout} unitPreference="kg" />
      </MemoryRouter>,
    );
    expect(screen.getByText("+1 more")).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("status messages go to the polite status line, never an alert", async () => {
    const { user } = await liveTimed();
    await user.click(screen.getByRole("button", { name: "Edit section Main" }));
    const dialog = screen.getByRole("dialog", { name: "Edit section" });
    await user.clear(within(dialog).getByLabelText("Rounds"));
    await user.type(within(dialog).getByLabelText("Rounds"), "6");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByTestId("session-announcement")).toHaveTextContent("Timer saved"));
    expect(screen.getByTestId("session-announcement")).toHaveAttribute("role", "status");
    expect(screen.queryAllByRole("alert").filter((a) => /Timer saved/.test(a.textContent ?? ""))).toEqual([]);
  });
});

describe("10.7 AC59 — Log result accessibly (Phase C)", () => {
  afterEach(() => document.documentElement.removeAttribute("data-theme"));
  const timers = {
    set_timer: { format: "set_timer", roundSeconds: 300, rounds: 3 },
    amrap: { format: "amrap", capSeconds: 720 },
    time_cap: { format: "time_cap", capSeconds: 900 },
  } as const;

  it.each(["light", "dark"].flatMap((theme) => (Object.keys(timers) as (keyof typeof timers)[]).map((format) => [theme, format] as const)))(
    "the sheet in each format (%s, %s): a labeled dialog, rows named Round n, grouped radios, named stepper buttons",
    async (theme, format) => {
      document.documentElement.setAttribute("data-theme", theme);
      const section = makeTimedSection({ name: "Main", timer: timers[format], roundTimes: [{ round: 1, seconds: 200 }] }) as TimedSection;
      render(<ResultSheet open section={section} busy={false} formError={null} onCancel={() => {}} onSave={() => {}} />);
      const dialog = screen.getByRole("dialog", { name: "Log result" });
      expect(within(dialog).getByLabelText("Round 1")).toBeInTheDocument();
      if (format === "time_cap") expect(within(dialog).getAllByRole("radio")).toHaveLength(2);
      // A Time Cap opens on Finished (no steppers until Hit the cap).
      if (format === "amrap") expect(within(dialog).getByRole("button", { name: "+1, increase rounds" })).toBeInTheDocument();
      for (const control of dialog.querySelectorAll("input, select")) expect(control).toHaveAccessibleName();
      await expectNoAxeViolations(dialog);
    },
  );

  it.each(["light", "dark"])("the heading with its sync tag, SyncStatus with timer entries, and the locked Timer group (%s)", async (theme) => {
    document.documentElement.setAttribute("data-theme", theme);
    const { container } = render(
      <>
        <SessionSection
          heading="Main"
          notes={null}
          timing={{ timer: timers.set_timer, result: null, roundTimes: [{ round: 1, seconds: 200 }] }}
          onLogResult={() => {}}
          sync={{ state: "pending" }}
          syncText={{ pending: RESULT_COPY.notSaved, failed: RESULT_COPY.notSavedFailed }}
        >
          {[]}
        </SessionSection>
        <SyncStatus pending={0} failed={0} pendingTimer={2} failedTimer={1} online onRetry={() => {}} onDiscardFailed={() => {}} onShowFailed={null} />
        <TimerFields idPrefix="locked" value={fieldsFromTimer(timers.amrap)} onChange={() => {}} disabled />
      </>,
    );
    expect(screen.getByText("Not saved yet")).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it.each([
    ["./result/ResultSheet.module.css", ".addRound"],
    ["./result/ResultSheet.module.css", ".clear"],
    // Spec 17.13 AC16: Finished / Hit the cap is a Segmented strip now; its options' 44 px is Segmented's own rule.
  ])("%s %s carries min-height: var(--tap-target-min)", (file, selector) => {
    expect(hasTapTarget(css[file], selector)).toBe(true);
  });
});
