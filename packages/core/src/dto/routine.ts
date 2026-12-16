/**
 * Routine DTOs (Spec 09 §5). Request bodies are `z.strictObject`; responses
 * are `z.object` allowlists. Cross-item rules live in `RoutineWriteSchema`'s
 * superRefine (D16) so a client gets every problem in one 422.
 */
import { z } from "zod";
import { ExerciseIdSchema, RoutineIdSchema, RoutineItemIdSchema, RoutineSectionIdSchema } from "../ids.js";
import { CONTROL_CHARS_MESSAGE, noControlChars, noControlCharsExceptWhitespace } from "./text.js";
import { PLANNED_REPS_MAX, PLANNED_REPS_MIN, PLANNED_SETS_PER_ITEM_MAX, PlannedSetInputSchema, PlannedSetSchema } from "./planned-set.js";
import { QUICK_LINE_KEYS } from "../plannedSets.js";
import { RoutineSectionInputSchema, RoutineSectionSchema, ROUTINE_SECTIONS_MAX, SECTION_KEY_PATTERN } from "./routine-section.js";
import { sectionOrderViolations, sectionSpanViolations } from "../sections.js";

export const ROUTINE_NAME_MAX = 80;
export const ROUTINE_NOTES_MAX = 2000;
export const ROUTINE_ITEM_NOTES_MAX = 500;
export const ROUTINES_PER_USER_MAX = 50;
export const ROUTINE_ITEMS_MAX = 30;
export const SUPERSET_GROUP_MEMBERS_MAX = 8;
/** The largest superset group number, on a routine item and on a workout exercise alike (one rule for both). */
export const SUPERSET_GROUP_VALUE_MAX = 99;
/** Spec 09.3 — a one-off expires this many days after it is created (the server adds `× 24` hours). */
export const ROUTINE_ONE_OFF_DAYS = 14;

/** A routine item's longest rest, in seconds. */
export const REST_SECONDS_MAX = 900;
/** A routine item's target RPE: 6 to 10, in half steps. */
export const TARGET_RPE_MIN = 6;
export const TARGET_RPE_MAX = 10;
/** A power of two, so `rpe / TARGET_RPE_STEP` is exact (`workoutRoutine.ts`' `rpeOk` relies on it). */
export const TARGET_RPE_STEP = 0.5;

const TargetFields = {
  targetSets: z.number().int().min(1).max(PLANNED_SETS_PER_ITEM_MAX).nullable().optional(),
  targetRepsLow: z.number().int().min(PLANNED_REPS_MIN).max(PLANNED_REPS_MAX).nullable().optional(),
  targetRepsHigh: z.number().int().min(PLANNED_REPS_MIN).max(PLANNED_REPS_MAX).nullable().optional(),
  targetRpe: z.number().min(TARGET_RPE_MIN).max(TARGET_RPE_MAX).multipleOf(TARGET_RPE_STEP).nullable().optional(),
  restSeconds: z.number().int().min(0).max(REST_SECONDS_MAX).nullable().optional(),
  supersetGroup: z.number().int().min(1).max(SUPERSET_GROUP_VALUE_MAX).nullable().optional(),
};

/** One item in a POST/PUT body. Position is the array index; never sent (AC11). */
export const RoutineItemInputSchema = z.strictObject({
  exerciseId: ExerciseIdSchema,
  ...TargetFields,
  notes: z
    .string()
    .min(1)
    .max(ROUTINE_ITEM_NOTES_MAX)
    .refine(noControlCharsExceptWhitespace, CONTROL_CHARS_MESSAGE)
    .nullable()
    .optional(),
  /** Spec 09.1 — the row form. Send this OR the quick-line fields, never both (AC7, by key presence). */
  sets: z.array(PlannedSetInputSchema).max(PLANNED_SETS_PER_ITEM_MAX).optional(),
  /** Spec 09.2 — names a declared `sections[*].key`; `null` / absent = loose. Request-local, never stored. */
  sectionKey: z.string().regex(SECTION_KEY_PATTERN).nullable().optional(),
});
export type RoutineItemInput = z.infer<typeof RoutineItemInputSchema>;

/** The whole routine's keys (D2). Split from its refinement so the create body can `.extend()` it (09.3 D12). */
const routineWriteBase = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(ROUTINE_NAME_MAX)
    .refine(noControlChars, CONTROL_CHARS_MESSAGE),
  notes: z
    .string()
    .min(1)
    .max(ROUTINE_NOTES_MAX)
    .refine(noControlCharsExceptWhitespace, CONTROL_CHARS_MESSAGE)
    .nullable()
    .optional(),
  /** Spec 09.2 — the routine's whole section list (D6). NOT nullable; absent = none. */
  sections: z.array(RoutineSectionInputSchema).max(ROUTINE_SECTIONS_MAX).optional(),
  items: z.array(RoutineItemInputSchema).min(1).max(ROUTINE_ITEMS_MAX),
});
type RoutineWriteBase = z.infer<typeof routineWriteBase>;

/** Per item: reps both-or-neither, low ≤ high (§6.2 step 2). */
function repIssues<T extends RoutineWriteBase>(doc: T, ctx: z.RefinementCtx<T>): void {
  doc.items.forEach((it, i) => {
    const low = it.targetRepsLow ?? null;
    const high = it.targetRepsHigh ?? null;
    if (low !== null && high === null) {
      ctx.addIssue({
        code: "custom",
        path: ["items", i, "targetRepsHigh"],
        message: "required when targetRepsLow is set",
      });
    } else if (low === null && high !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["items", i, "targetRepsLow"],
        message: "required when targetRepsHigh is set",
      });
    } else if (low !== null && high !== null && low > high) {
      ctx.addIssue({
        code: "custom",
        path: ["items", i, "targetRepsLow"],
        message: "must be at most targetRepsHigh",
      });
    }
  });
}

/** Spec 09.1 AC7 / AC4: one form per item; per-row pair rules. */
function formIssues<T extends RoutineWriteBase>(doc: T, ctx: z.RefinementCtx<T>): void {
  doc.items.forEach((it, i) => {
    if (it.sets === undefined) return;
    if (QUICK_LINE_KEYS.some((k) => Object.hasOwn(it, k))) {
      ctx.addIssue({
        code: "custom",
        path: ["items", i, "sets"],
        message: "send either sets or the quick-line fields (targetSets, targetRepsLow, targetRepsHigh), not both",
      });
    }
    it.sets.forEach((row, j) => {
      const lo = row.repsLow ?? null;
      const hi = row.repsHigh ?? null;
      if (lo !== null && hi === null) {
        ctx.addIssue({ code: "custom", path: ["items", i, "sets", j, "repsHigh"], message: "required when repsLow is set" });
      } else if (lo === null && hi !== null) {
        ctx.addIssue({ code: "custom", path: ["items", i, "sets", j, "repsLow"], message: "required when repsHigh is set" });
      } else if (lo !== null && hi !== null && lo > hi) {
        ctx.addIssue({ code: "custom", path: ["items", i, "sets", j, "repsLow"], message: "must be at most repsHigh" });
      }
      const w = row.weight ?? null;
      const u = row.weightUnit ?? null;
      if (w !== null && u === null) {
        ctx.addIssue({ code: "custom", path: ["items", i, "sets", j, "weightUnit"], message: "required when weight is set" });
      } else if (w === null && u !== null) {
        ctx.addIssue({ code: "custom", path: ["items", i, "sets", j, "weight"], message: "required when weightUnit is set" });
      }
    });
  });
}

/** Across items: every distinct group has 2..8 members (D9). */
function supersetIssues<T extends RoutineWriteBase>(doc: T, ctx: z.RefinementCtx<T>): void {
  const members = new Map<number, number[]>();
  doc.items.forEach((it, i) => {
    const g = it.supersetGroup ?? null;
    if (g === null) return;
    const list = members.get(g) ?? [];
    list.push(i);
    members.set(g, list);
  });
  for (const indexes of members.values()) {
    if (indexes.length === 1) {
      ctx.addIssue({
        code: "custom",
        path: ["items", indexes[0]!, "supersetGroup"],
        message: "a superset group needs at least 2 members",
      });
    }
    for (const i of indexes.slice(SUPERSET_GROUP_MEMBERS_MAX)) {
      ctx.addIssue({
        code: "custom",
        path: ["items", i, "supersetGroup"],
        message: `a superset group has at most ${SUPERSET_GROUP_MEMBERS_MAX} members`,
      });
    }
  }
}

/** Spec 09.2 AC5–AC8. Keys resolve through a Map: `constructor` / `__proto__` match the key pattern. */
function sectionIssues<T extends RoutineWriteBase>(doc: T, ctx: z.RefinementCtx<T>): void {
  const keyIndex = new Map<string, number>();
  (doc.sections ?? []).forEach((s, j) => {
    if (keyIndex.has(s.key)) {
      ctx.addIssue({ code: "custom", path: ["sections", j, "key"], message: "must be unique within the routine" });
    } else {
      keyIndex.set(s.key, j);
    }
  });
  // refs[i]: section index, null (loose), or undefined (unresolved — already reported once).
  const refs: (number | null | undefined)[] = doc.items.map((it, i) => {
    const key = it.sectionKey ?? null;
    if (key === null) return null;
    const j = keyIndex.get(key);
    // A key that fails the pattern was already reported by the field schema; don't report it twice.
    if (j === undefined && SECTION_KEY_PATTERN.test(key)) {
      ctx.addIssue({
        code: "custom",
        path: ["items", i, "sectionKey"],
        message: "must name a section declared in sections",
      });
    }
    return j;
  });
  const resolved = doc.items.flatMap((_, i) => (refs[i] === undefined ? [] : [i]));
  const resolvedRefs = resolved.map((i) => refs[i] as number | null);
  for (const k of sectionOrderViolations(resolvedRefs)) {
    ctx.addIssue({
      code: "custom",
      path: ["items", resolved[k]!, "sectionKey"],
      message: "list loose exercises first, then each section in order",
    });
  }
  const resolvedGroups = resolved.map((i) => doc.items[i]!.supersetGroup ?? null);
  for (const k of sectionSpanViolations(resolvedGroups, resolvedRefs)) {
    ctx.addIssue({
      code: "custom",
      path: ["items", resolved[k]!, "supersetGroup"],
      message: "a superset can't span sections",
    });
  }
}

/** The cross-item rules, shared by the PUT and POST bodies. The order is the order of issues in a 422 body. */
function refineRoutineDocument<T extends RoutineWriteBase>(doc: T, ctx: z.RefinementCtx<T>): void {
  repIssues(doc, ctx);
  formIssues(doc, ctx);
  supersetIssues(doc, ctx);
  sectionIssues(doc, ctx);
}

/** PUT /v1/routines/{id} body — the whole routine, replaced as one (D2). Never carries the one-off mark (09.3 AC5). */
export const RoutineWriteSchema = routineWriteBase.superRefine(refineRoutineDocument);
export type RoutineWrite = z.infer<typeof RoutineWriteSchema>;

/** POST /v1/routines body — the write body plus `oneOff: true` (Spec 09.3 AC5); the expiry is server-written. */
export const RoutineCreateSchema = routineWriteBase
  .extend({ oneOff: z.literal(true).optional() })
  .superRefine(refineRoutineDocument);
export type RoutineCreate = z.infer<typeof RoutineCreateSchema>;

export const RoutineItemSchema = z.object({
  id: RoutineItemIdSchema,
  position: z.number().int().min(0),
  exerciseId: ExerciseIdSchema,
  targetSets: z.number().int().nullable(),
  targetRepsLow: z.number().int().nullable(),
  targetRepsHigh: z.number().int().nullable(),
  /** Decimal on the wire (8.5); stored as tenths (D5). */
  targetRpe: z.number().nullable(),
  restSeconds: z.number().int().nullable(),
  /** Dense 1, 2, 3 … on a routine (D9). */
  supersetGroup: z.number().int().nullable(),
  notes: z.string().nullable(),
  /** Spec 09.1 — the planned sets, ordered by position. Always an array; `[]` = no plan. */
  sets: z.array(PlannedSetSchema),
  /** Spec 09.2 — the section this item belongs to, `null` = loose. Required-nullable, always last. */
  sectionId: RoutineSectionIdSchema.nullable(),
});
export type RoutineItem = z.infer<typeof RoutineItemSchema>;

export const RoutineSchema = z.object({
  id: RoutineIdSchema,
  name: z.string(),
  notes: z.string().nullable(),
  /** Spec 09.2 — ordered by position; `[]` for a routine without sections. */
  sections: z.array(RoutineSectionSchema),
  items: z.array(RoutineItemSchema),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  /** Spec 09.3 — when a one-off expires; `null` = an ordinary routine. Required-nullable, always last (the ETag). */
  oneOffUntil: z.iso.datetime({ offset: true }).nullable(),
});
export type Routine = z.infer<typeof RoutineSchema>;

export const RoutineListResponseSchema = z.object({ routines: z.array(RoutineSchema) });
export type RoutineListResponse = z.infer<typeof RoutineListResponseSchema>;
