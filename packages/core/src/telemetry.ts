import { z } from "zod";
import { MODALITY_VALUES, SET_TYPE_VALUES } from "./enums.js";

/**
 * Spec 13.2 — the one table of what the app may count. The web's `track()` calls and the API's
 * `POST /v1/telemetry` both read it: the API drops anything it doesn't list, and Phase B's web scan
 * fails on a `track()` call it doesn't know. A new event is a row here and a call in the same PR.
 *
 * Labels hold only values from a fixed list (anything else is counted as `other`); training
 * quantities are never labels or timings, only `dropped` (DESIGN §8.1, spec AC2).
 */

export const WEB_VITALS = ["LCP", "INP", "CLS"] as const;
export type WebVital = (typeof WEB_VITALS)[number];

export const FORM_FACTORS = ["phone", "desktop"] as const;
export type FormFactor = (typeof FORM_FACTORS)[number];

/** Spec 13.2 §6.3 — the six screens whose time to show their data is measured. */
export const SCREENS = ["workouts", "active-session", "history", "finished-workout", "routines", "exercise"] as const;
export type ScreenName = (typeof SCREENS)[number];

export type TelemetryLabelValue = string | boolean;

export interface TelemetryEventRule {
  /** Property → its allowed values. A value outside the list is recorded as `other`. */
  readonly labels?: Readonly<Record<string, readonly TelemetryLabelValue[]>>;
  /** The property `status` becomes the label `status_class`; `zero` names what a status of 0 means. */
  readonly status?: { readonly zero: "none" | "blocked" };
  /** The one property recorded as a timing histogram, in milliseconds. */
  readonly timing?: string;
  /** At most two of `labels`' keys, carried on the timing histogram. */
  readonly histogramLabels?: readonly string[];
  /** Properties the code sends that are discarded on purpose. */
  readonly dropped?: readonly string[];
}

/** Every property that describes training. None may be a label or a timing (spec AC2). */
export const TRAINING_PROPS = [
  "setCount",
  "exerciseCount",
  "durationMin",
  "incompleteCount",
  "routineCount",
  "daysBack",
  "unloggedPlannedSets",
] as const;

export const STATUS_CLASSES = ["none", "blocked", "4xx", "5xx", "other"] as const;

const BOOL = [true, false] as const;
const MODALITY = [...MODALITY_VALUES];
const SET_TYPE = [...SET_TYPE_VALUES];
/** `@sin/core` section-timer formats (`dto/section-timer.ts`). */
const TIMER_FORMATS = ["set_timer", "amrap", "time_cap"] as const;

export const TELEMETRY_EVENTS: Readonly<Record<string, TelemetryEventRule>> = /* @__PURE__ */ Object.freeze({
  // useBeginWorkout.ts
  workout_started: { labels: { resumed: BOOL, fromRoutine: BOOL } },
  // ActiveSession.tsx, WorkoutsScreen.tsx, useGonePath.ts (GoneReason: "gone" | "finished")
  workout_conflict: {
    labels: { kind: ["gone", "finished", "stale-position", "unavailable", "retired", "unchecked", "stale-target"] },
  },
  workout_finish_elsewhere: {},
  // finishLanding.ts trackFinished
  workout_finished: {
    labels: { endedEarly: BOOL, hadPlannedDuration: BOOL, queued: BOOL, viaReplay: BOOL },
    timing: "waitedMs",
    histogramLabels: ["queued"],
    dropped: ["exerciseCount", "setCount", "durationMin", "unloggedPlannedSets"],
  },
  // useWorkoutMutations.ts applyQueuedFinish (reason: "offline" | "slow")
  workout_finish_queued: { labels: { reason: ["offline", "slow"] } },
  // outbox.ts: 0 when an earlier failed op blocked the finish
  workout_finish_failed: { status: { zero: "blocked" } },
  // useWorkoutMutations.ts ("unsent", and phase: "active" | "finished")
  workout_discarded: { labels: { phase: ["unsent", "active", "finished"] }, dropped: ["setCount"] },
  // useChangeTime.ts (where: "live" | "edit"; changedGroups: "start" | "duration" | "both")
  workout_retimed: {
    labels: { where: ["live", "edit"], changed: ["start", "duration", "both"] },
    dropped: ["daysBack"],
  },
  // EditWorkoutScreen.tsx (SummarySection: "workouts" | "history")
  workout_edit_opened: { labels: { section: ["workouts", "history"] } },
  // EditWorkoutScreen.tsx
  workout_edit_refused: { labels: { reason: ["would_be_empty"], choice: ["kept", "deleted"] } },
  // useEditMutations.ts EditKind
  workout_edit: {
    labels: {
      edit: [
        "set_added",
        "set_changed",
        "set_deleted",
        "exercise_added",
        "exercise_removed",
        "exercise_moved",
        "exercise_regrouped",
        "exercise_noted",
        "details_changed",
        "section_added",
        "section_changed",
        "section_removed",
        "exercise_sectioned",
        "section_timer_changed",
        "section_result_changed",
      ],
    },
  },
  finish_blocked: { dropped: ["incompleteCount"] },
  exercise_added: { labels: { modality: MODALITY } },
  exercise_removed: { dropped: ["setCount"] },
  // useRegroup.ts (supersets.ts move op: "up" | "down")
  exercise_moved: { labels: { direction: ["up", "down"] } },
  // ExercisePicker.tsx PickSource
  exercise_picked: { labels: { source: ["recent", "list", "search"] }, timing: "msSinceOpen", histogramLabels: ["source"] },
  exercise_sectioned: {},
  set_logged: {
    labels: { modality: MODALITY, setType: SET_TYPE, edited: BOOL },
    timing: "msToLog",
    histogramLabels: ["modality"],
  },
  set_edited: { labels: { modality: MODALITY } },
  set_deleted: { labels: { modality: MODALITY, viaUndo: BOOL } },
  set_sync_delayed: { timing: "ms" },
  set_sync_failed: { status: { zero: "none" } },
  section_added: {},
  section_edited: {},
  section_removed: { dropped: ["exerciseCount"] },
  // useSectionMutations.ts ("none" when the timer is cleared)
  section_timer_set: { labels: { format: ["none", ...TIMER_FORMATS] } },
  // useResultMutations.ts (only a timed section)
  section_result_logged: { labels: { format: TIMER_FORMATS } },
  custom_exercise_created: {},
  custom_exercise_forked: {},
  custom_exercise_updated: { labels: { typeChanged: BOOL } },
  custom_exercise_deleted: { dropped: ["routineCount"] },
  // catalogStore.ts ("corrupt", and catalogSync.ts reset reasons "410" | "422")
  catalog_reset: { labels: { reason: ["corrupt", "410", "422"] } },
  profile_saved: {},
  // Spec 13.2 §6.3 (Phase B)
  screen_shown: { labels: { screen: SCREENS, form: FORM_FACTORS }, timing: "ms", histogramLabels: ["screen", "form"] },
} satisfies Record<string, TelemetryEventRule>);

export const TELEMETRY_MAX_ITEMS = 50;
export const TELEMETRY_MAX_BODY_BYTES = 16_384;
/** The largest timing, LCP or INP accepted, in milliseconds (ten minutes). */
export const TELEMETRY_VALUE_MAX = 600_000;
export const CLS_MAX = 10;

const TOO_MANY_ITEMS_MESSAGE = "at most 50 events and vitals in all";
const TOO_MANY_PROPS_MESSAGE = "at most 12 properties";

const propValue = z.union([z.string().max(64), z.number().finite(), z.boolean()]);

const telemetryEventSchema = z.strictObject({
  name: z.string().regex(/^[a-z_]{1,64}$/),
  props: z
    .record(z.string().regex(/^[A-Za-z]{1,32}$/), propValue)
    .refine((p) => Object.keys(p).length <= 12, { message: TOO_MANY_PROPS_MESSAGE })
    .optional(),
});

const telemetryVitalSchema = z.strictObject({
  vital: z.enum(WEB_VITALS),
  value: z.number().finite().min(0).max(TELEMETRY_VALUE_MAX),
  form: z.enum(FORM_FACTORS),
});

/** Spec 13.2 AC3 — a batch from the app: at most 50 items in all. */
export const telemetryBatchSchema = z
  .strictObject({
    events: z.array(telemetryEventSchema).max(TELEMETRY_MAX_ITEMS).optional(),
    vitals: z.array(telemetryVitalSchema).max(TELEMETRY_MAX_ITEMS).optional(),
  })
  .refine((b) => (b.events?.length ?? 0) + (b.vitals?.length ?? 0) <= TELEMETRY_MAX_ITEMS, {
    message: TOO_MANY_ITEMS_MESSAGE,
  });

export type TelemetryBatch = z.infer<typeof telemetryBatchSchema>;
