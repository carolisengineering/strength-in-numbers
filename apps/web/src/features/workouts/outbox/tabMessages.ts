import { SetEntrySchema, WorkoutDetailSchema, WorkoutExerciseSchema, WorkoutSectionSchema } from "@sin/core";
import { z } from "zod";

import { TolerantUpdatedWorkoutSchema } from "../../records/tolerantRecords";
import { OutboxOpSchema } from "./ops";

/**
 * Spec 06.6 §3: every message on a user's `sin:workouts:<userId>` channel. A tab parses each one it hears, and drops an
 * unknown `type` or a malformed body silently (§9: a forged message could only make a tab re-read or write a server row
 * into its own cache). Messages carry op ids and the server's rows, never a token, a key or an email.
 */
const op = OutboxOpSchema;

const FinishResultSchema = z.discriminatedUnion("outcome", [
  // Spec 07.5 AC3: a record type a newer bundle knows is dropped, not the whole landing.
  z.object({ outcome: z.literal("landed"), updated: TolerantUpdatedWorkoutSchema }),
  z.object({ outcome: z.enum(["ours", "elsewhere"]), detail: WorkoutDetailSchema }),
]);

export const TabMessageSchema = z.discriminatedUnion("type", [
  // Outcomes (§6.3): posted by the sender after its own callback ran; the others run only the cache writes.
  z.object({ type: z.literal("synced"), op, row: SetEntrySchema.nullable() }),
  z.object({ type: z.literal("note-synced"), op, exercise: WorkoutExerciseSchema.nullable() }),
  z.object({ type: z.literal("section-synced"), op, section: WorkoutSectionSchema.nullable(), gone: z.boolean() }),
  z.object({ type: z.literal("failed"), op }),
  z.object({ type: z.literal("finish-synced"), op, result: FinishResultSchema }),
  z.object({ type: z.literal("finish-failed"), op }),
  z.object({ type: z.literal("discarded"), ops: z.array(op) }),
  // Who sends (§6.2).
  z.object({ type: z.literal("handoff") }),
  z.object({ type: z.literal("handoff-ack") }),
  z.object({ type: z.literal("sender-hidden") }),
  // A tab has just started listening: a sender at the back says so again (it may have said it before this tab heard).
  z.object({ type: z.literal("tab-opened") }),
  z.object({ type: z.literal("retry") }),
  z.object({ type: z.literal("exercise-removed"), workoutExerciseId: z.string().min(1) }),
  // A structure write landed (§6.4): the others re-read `/active`.
  z.object({ type: z.literal("active-changed") }),
]);

export type TabMessage = z.infer<typeof TabMessageSchema>;
export type TabOutcome = Extract<TabMessage, { type: "synced" | "note-synced" | "section-synced" | "failed" | "finish-synced" | "finish-failed" | "discarded" }>;

/** The message, or `null` for anything this bundle doesn't know or can't read. Never throws. */
export function parseTabMessage(value: unknown): TabMessage | null {
  const parsed = TabMessageSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
