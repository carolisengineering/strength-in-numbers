// Fake API data for the screenshot harness. Every payload is validated against the real
// @sin/core response schemas in the browser before capture (payloadChecks), so the SPA's strict local-env parse accepts it.
import { liftsWithBeatenRecords, sectionScore } from "@sin/core";

const TZ = "America/Chicago";

const uuid = (prefix, n) => `${prefix}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const USER_ID = uuid("a0000000", 1);

// #459: one fixed instant, so two runs of the same code draw the same dates and times. capture.mjs pauses the page
// clock here too. A Wednesday at 10:30 in America/Chicago (CDT), the harness's time zone: 4 h 30 min from UTC
// midnight (so "today" never flips mid-run), months from a DST change, and 30 min from the Hevy pacer's quiet minute.
export const FIXED_NOW = Date.parse("2026-06-10T15:30:00.000Z");
/** Minor 530's long moment: a start on Sep 30 (the longest month and day names), after FIXED_NOW, so its header is
 *  shot at LONG_MOMENT_NOW, 66 days on, where the clock reads four-digit hours. At FIXED_NOW it would read 0:00. */
export const LONG_MOMENT_START = "2026-09-30T17:05:00.000Z";
export const LONG_MOMENT_NOW = Date.parse("2026-12-05T15:30:00.000Z");
const NOW = FIXED_NOW;
const MIN = 60_000;
const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();

function tzOffsetMinutes(ms) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: TZ, timeZoneName: "longOffset" }).formatToParts(new Date(ms));
  const name = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const m = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
  if (!m) return 0;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}
function localDate(ms) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

export const me = {
  id: USER_ID,
  email: "carol@example.com",
  displayName: "Carol",
  unitPreference: "kg",
  timezone: TZ,
  createdAt: iso(NOW - 120 * DAY),
};

export const muscleGroups = [
  ["quads", "Quadriceps"], ["hamstrings", "Hamstrings"], ["glutes", "Glutes"], ["chest", "Chest"],
  ["back", "Back"], ["lats", "Lats"], ["shoulders", "Shoulders"], ["biceps", "Biceps"],
  ["triceps", "Triceps"], ["core", "Core"], ["cardio", "Cardio"],
].map(([id, name], i) => ({ id, name, displayOrder: i + 1 }));

export const equipment = [
  ["barbell", "Barbell"], ["dumbbell", "Dumbbell"], ["machine", "Machine"], ["cable", "Cable"],
  ["bodyweight", "Bodyweight"], ["rower", "Rowing machine"],
].map(([id, name], i) => ({ id, name, displayOrder: i + 1 }));

const EX = [
  ["back_squat", "Back Squat", "weight_reps", "quads", ["glutes", "hamstrings"], "barbell"],
  ["bench_press", "Bench Press", "weight_reps", "chest", ["triceps", "shoulders"], "barbell"],
  ["deadlift", "Deadlift", "weight_reps", "hamstrings", ["glutes", "back"], "barbell"],
  ["overhead_press", "Overhead Press", "weight_reps", "shoulders", ["triceps"], "barbell"],
  ["barbell_row", "Barbell Row", "weight_reps", "back", ["lats", "biceps"], "barbell"],
  ["pull_up", "Pull-up", "bodyweight_reps", "lats", ["biceps"], "bodyweight"],
  ["romanian_deadlift", "Romanian Deadlift", "weight_reps", "hamstrings", ["glutes"], "barbell"],
  ["incline_db_press", "Incline Dumbbell Press", "weight_reps", "chest", ["shoulders"], "dumbbell"],
  ["lat_pulldown", "Lat Pulldown", "weight_reps", "lats", ["biceps"], "cable"],
  ["leg_press", "Leg Press", "weight_reps", "quads", ["glutes"], "machine"],
  ["lateral_raise", "Dumbbell Lateral Raise", "weight_reps", "shoulders", [], "dumbbell"],
  ["barbell_curl", "Barbell Curl", "weight_reps", "biceps", [], "barbell"],
  ["triceps_pushdown", "Triceps Pushdown", "weight_reps", "triceps", [], "cable"],
  ["weighted_dip", "Weighted Dip", "weighted_bodyweight", "triceps", ["chest"], "bodyweight"],
  ["plank", "Plank", "duration", "core", [], "bodyweight"],
  ["row_erg", "Rowing Machine", "distance_duration", "cardio", ["back"], "rower"],
  // Spec 18.1 AC25: one exercise of each new type.
  ["echo_bike", "Echo Bike", "calories", "cardio", [], "machine"],
  ["farmer_carry", "Farmer Carry", "weight_distance", "core", [], "dumbbell"],
  ["sandbag_hold", "Weighted Sandbag Hold", "weight_duration", "core", [], "bodyweight"],
];

export const exercises = EX.map(([key, name, modality, primary, secondary, equip], i) => ({
  id: uuid("e0000000", i + 1),
  catalogKey: key,
  ownerUserId: null,
  name,
  modality,
  primaryMuscleId: primary,
  secondaryMuscleIds: secondary,
  equipmentId: equip,
  isActive: true,
  forkedFromExerciseId: null,
  createdAt: iso(NOW - 200 * DAY),
  updatedAt: iso(NOW - 200 * DAY),
}));
// Spec 10.4 AC39: one custom exercise, so the import's Check screen shows an exact card ("Push Press").
exercises.push({
  id: uuid("e0000000", EX.length + 1),
  catalogKey: null,
  ownerUserId: me.id,
  name: "Push Press",
  modality: "weight_reps",
  primaryMuscleId: "shoulders",
  secondaryMuscleIds: ["triceps"],
  equipmentId: "barbell",
  isActive: true,
  forkedFromExerciseId: null,
  createdAt: iso(NOW - 30 * DAY),
  updatedAt: iso(NOW - 30 * DAY),
});
const exByKey = Object.fromEntries(exercises.map((e) => [e.catalogKey, e]));
// Spec 18.2 AC27: the lifter's copy of a logged built-in (the list shows the copy, dated by the built-in's sets).
exercises.push({
  id: uuid("e0000000", EX.length + 2),
  catalogKey: null,
  ownerUserId: me.id,
  name: "Rowing Machine (mine)",
  modality: "distance_duration",
  primaryMuscleId: "cardio",
  secondaryMuscleIds: ["back"],
  equipmentId: "rower",
  isActive: true,
  forkedFromExerciseId: exByKey.row_erg.id,
  createdAt: iso(NOW - 10 * DAY),
  updatedAt: iso(NOW - 10 * DAY),
});

/**
 * Spec 18.2 Phase B: the lifter's own copy of Bench Press, served only by the manage-exercise captures (so every
 * other capture keeps the built-in), with routines that now use the copy.
 */
export const benchCopy = {
  ...exByKey.bench_press,
  id: uuid("e0000000", EX.length + 3),
  catalogKey: null,
  ownerUserId: me.id,
  name: "Bench Press (mine)",
  forkedFromExerciseId: exByKey.bench_press.id,
  createdAt: iso(NOW - 5 * DAY),
  updatedAt: iso(NOW - 5 * DAY),
};

/** An exercise's lineage root: a fork's built-in, else itself (Spec 03.4 `lineageRootId`). */
export const rootOf = (id) => [...exercises, benchCopy].find((e) => e.id === id)?.forkedFromExerciseId ?? id;

/** Spec 18.2 AC27: a schema-valid catalog of `n` own exercises, for the 600-row capture. */
export function manyExercises(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: uuid("e1000000", i + 1),
    catalogKey: null,
    ownerUserId: me.id,
    name: `Exercise ${String(i + 1).padStart(3, "0")}`,
    modality: i % 3 === 0 ? "bodyweight_reps" : "weight_reps",
    primaryMuscleId: null,
    secondaryMuscleIds: [],
    equipmentId: null,
    isActive: true,
    forkedFromExerciseId: null,
    createdAt: iso(NOW - 100 * DAY),
    updatedAt: iso(NOW - 100 * DAY),
  }));
}

// ---------------------------------------------------------------- routines
const ps = (setType, repsLow, repsHigh, weight) => ({
  setType, repsLow, repsHigh, weight, weightUnit: weight === null ? null : "kg",
});
let itemN = 0;
function item(key, position, o = {}) {
  const sets = o.sets ?? [];
  const working = sets.filter((s) => s.setType === "working");
  const lows = working.map((s) => s.repsLow).filter((x) => x !== null);
  const highs = working.map((s) => s.repsHigh).filter((x) => x !== null);
  return {
    id: uuid("b1000000", ++itemN),
    position,
    exerciseId: exByKey[key].id,
    // Spec 17.8 §6.4: every row, warm-ups included, as production derives it (deriveTargets), so the card line agrees with "Set 2 of 4".
    targetSets: o.targetSets ?? (sets.length || null),
    targetRepsLow: o.targetRepsLow ?? (lows.length ? Math.min(...lows) : null),
    targetRepsHigh: o.targetRepsHigh ?? (highs.length ? Math.max(...highs) : null),
    targetRpe: o.targetRpe ?? null,
    restSeconds: o.restSeconds ?? null,
    supersetGroup: o.supersetGroup ?? null,
    notes: o.notes ?? null,
    sets,
    sectionId: o.sectionId ?? null,
  };
}
const rep = (n, row) => Array.from({ length: n }, () => ({ ...row }));

const PUSH_ID = uuid("b0000000", 1);
const LOWER_ID = uuid("b0000000", 2);
const PULL_ID = uuid("b0000000", 3);
const SEC_MAIN = uuid("b2000000", 1);
const SEC_ACC = uuid("b2000000", 2);

export const routines = [
  {
    id: PUSH_ID,
    name: "Push Day",
    notes: "Keep rest short on the accessories. Add 2.5 kg to bench when all working sets hit 5.",
    sections: [
      { id: SEC_MAIN, position: 0, name: "Main lifts", notes: "Full warm-up before the first working set.", timer: null },
      { id: SEC_ACC, position: 1, name: "Accessories", notes: null, timer: null },
    ],
    items: [
      item("bench_press", 0, {
        sectionId: SEC_MAIN, restSeconds: 180, targetRpe: 8,
        notes: "Pause the first rep of each working set.",
        sets: [ps("warmup", 8, 8, 40), ps("warmup", 5, 5, 60), ...rep(3, ps("working", 5, 5, 82.5))],
      }),
      item("overhead_press", 1, {
        sectionId: SEC_MAIN, restSeconds: 150,
        sets: [ps("warmup", 5, 5, 30), ...rep(3, ps("working", 6, 8, 47.5))],
      }),
      item("incline_db_press", 2, { sectionId: SEC_ACC, supersetGroup: 1, restSeconds: 90, sets: rep(3, ps("working", 8, 12, 26)) }),
      item("lateral_raise", 3, { sectionId: SEC_ACC, supersetGroup: 1, restSeconds: 90, sets: rep(3, ps("working", 12, 15, 10)) }),
      item("triceps_pushdown", 4, { sectionId: SEC_ACC, supersetGroup: 2, sets: rep(3, ps("working", 10, 12, 32.5)) }),
      item("weighted_dip", 5, { sectionId: SEC_ACC, supersetGroup: 2, sets: rep(3, ps("working", 6, 10, 10)) }),
    ],
    createdAt: iso(NOW - 60 * DAY),
    updatedAt: iso(NOW - 3 * DAY),
    oneOffUntil: null,
  },
  {
    id: LOWER_ID,
    name: "Lower A",
    notes: null,
    sections: [],
    items: [
      item("back_squat", 0, { restSeconds: 180, sets: rep(5, ps("working", 5, 5, null)) }),
      item("romanian_deadlift", 1, { restSeconds: 120, sets: rep(3, ps("working", 8, 10, null)) }),
      item("leg_press", 2, { sets: rep(3, ps("working", 10, 12, null)) }),
      item("plank", 3, { targetSets: 3, sets: rep(3, ps("working", null, null, null)), notes: "45–60 s holds" }),
    ],
    createdAt: iso(NOW - 58 * DAY),
    updatedAt: iso(NOW - 58 * DAY),
    oneOffUntil: null,
  },
  {
    id: PULL_ID,
    name: "Pull Day",
    notes: "Straps allowed on the last deadlift set only.",
    sections: [],
    items: [
      item("deadlift", 0, { restSeconds: 240, targetRpe: 8.5, sets: [ps("warmup", 5, 5, 100), ...rep(3, ps("working", 3, 5, 150))] }),
      item("pull_up", 1, { sets: rep(4, ps("working", 6, 10, null)) }),
      item("barbell_row", 2, { supersetGroup: 1, sets: rep(3, ps("working", 8, 10, 70)) }),
      item("lat_pulldown", 3, { supersetGroup: 1, sets: rep(3, ps("working", 10, 12, 60)) }),
      item("barbell_curl", 4, { targetSets: 3, targetRepsLow: 10, targetRepsHigh: 12, sets: rep(3, ps("working", 10, 12, null)) }),
    ],
    createdAt: iso(NOW - 55 * DAY),
    updatedAt: iso(NOW - 10 * DAY),
    oneOffUntil: null,
  },
];

/**
 * Spec 10.5 AC26: a routine saved from text (a one-off), served only by the one-off captures so every
 * other routines shot stays as it was.
 */
export const CLASS = {
  id: uuid("b0000000", 9),
  name: "Class Fri 16 Oct",
  notes: null,
  sections: [],
  items: [
    item("back_squat", 0, { supersetGroup: 1, sets: rep(3, ps("working", 10, 10, null)) }),
    item("barbell_row", 1, { supersetGroup: 1, sets: rep(3, ps("working", 10, 10, null)) }),
    item("bench_press", 2, { supersetGroup: 2, sets: rep(3, ps("working", 8, 8, null)) }),
    item("lateral_raise", 3, { supersetGroup: 2, sets: rep(3, ps("working", 12, 12, null)) }),
    item("romanian_deadlift", 4, { sets: rep(3, ps("working", 10, 10, null)) }),
    item("plank", 5, { targetSets: 3, sets: rep(3, ps("working", null, null, null)) }),
  ],
  createdAt: iso(NOW - 5 * MIN),
  updatedAt: iso(NOW - 5 * MIN),
  oneOffUntil: iso(NOW - 5 * MIN + 14 * DAY),
};

/**
 * Spec 10.7 AC63: a routine with two timed sections — "Main" a Set Timer of 5 × 5:00 holding two grouped
 * exercises, "Finisher" an AMRAP of 12:00 holding three. Served only while `showTimed` is on.
 */
const SEC_TIMED_MAIN = uuid("b2000000", 9);
const SEC_TIMED_FIN = uuid("b2000000", 10);
export const TIMED = {
  id: uuid("b0000000", 10),
  name: "Conditioning",
  notes: null,
  sections: [
    { id: SEC_TIMED_MAIN, position: 0, name: "Main", notes: "Rest what's left of each round.", timer: { format: "set_timer", roundSeconds: 300, rounds: 5 } },
    { id: SEC_TIMED_FIN, position: 1, name: "Finisher", notes: null, timer: { format: "amrap", capSeconds: 720 } },
  ],
  items: [
    item("back_squat", 0, { sectionId: SEC_TIMED_MAIN, supersetGroup: 1, sets: rep(5, ps("working", 5, 5, null)) }),
    item("barbell_row", 1, { sectionId: SEC_TIMED_MAIN, supersetGroup: 1, sets: rep(5, ps("working", 8, 8, null)) }),
    item("lateral_raise", 2, { sectionId: SEC_TIMED_FIN, supersetGroup: 2, sets: [ps("working", 12, 12, null)] }),
    item("romanian_deadlift", 3, { sectionId: SEC_TIMED_FIN, supersetGroup: 2, sets: [ps("working", 10, 10, null)] }),
    item("plank", 4, { sectionId: SEC_TIMED_FIN, supersetGroup: 2, targetSets: 1, sets: [ps("working", null, null, null)] }),
  ],
  createdAt: iso(NOW - 2 * DAY),
  updatedAt: iso(NOW - 2 * DAY),
  oneOffUntil: null,
};

// ---------------------------------------------------------------- workouts
let weN = 0;
let setN = 0;
let cgN = 0;

function makeSet(weId, setNumber, ex, s, completedMs) {
  const w = s.weight ?? null;
  // Spec 07.5 AC40: a set may be logged in lb (`unit: "lb"`); its canonical kg is rounded to the gram, as the API stores it.
  const lb = s.unit === "lb";
  return {
    id: uuid("d0000000", ++setN),
    workoutExerciseId: weId,
    clientGeneratedId: uuid("c1000000", ++cgN),
    setNumber,
    setType: s.type ?? "working",
    reps: s.reps ?? null,
    weight: w,
    weightUnit: w === null ? null : lb ? "lb" : "kg",
    weightKg: w === null ? null : lb ? Math.round(w * 453.59237) / 1000 : w,
    distance: s.distance ?? null,
    distanceUnit: s.distance != null ? "m" : null,
    distanceM: s.distance ?? null,
    durationS: s.durationS ?? null,
    calories: s.calories ?? null,
    rpe: s.rpe ?? null,
    isComplete: true,
    completedAt: iso(completedMs),
    createdAt: iso(completedMs),
    updatedAt: iso(completedMs),
  };
}

/** exs: [{ key, sets: [{reps, weight, type?, rpe?}], superset?, sectionId?, routineItem? , notes? }] */
function makeWorkout(n, startMs, durationMin, exs, opts = {}) {
  const id = uuid("f0000000", n);
  let t = startMs + 4 * MIN;
  const exercisesOut = exs.map((e, position) => {
    const ex = exByKey[e.key];
    const weId = uuid("f1000000", ++weN);
    const ri = e.routineItem ?? null;
    const sets = e.sets.map((s, i) => {
      t += 2.5 * MIN;
      return makeSet(weId, i + 1, ex, s, t);
    });
    return {
      id: weId,
      workoutId: id,
      position,
      exerciseId: ex.id,
      exerciseNameSnapshot: ex.name,
      modalitySnapshot: ex.modality,
      notes: e.notes ?? ri?.notes ?? null,
      createdAt: iso(startMs + position * MIN),
      updatedAt: iso(startMs + position * MIN),
      targetSets: ri?.targetSets ?? null,
      targetRepsLow: ri?.targetRepsLow ?? null,
      targetRepsHigh: ri?.targetRepsHigh ?? null,
      targetRpe: ri?.targetRpe ?? null,
      restSeconds: ri?.restSeconds ?? null,
      supersetGroup: e.superset ?? ri?.supersetGroup ?? null,
      plannedSets: ri?.sets ?? [],
      sectionId: e.sectionId ?? null,
      sets,
    };
  });
  return {
    id,
    title: opts.title ?? null,
    notes: opts.notes ?? null,
    startedAt: iso(startMs),
    endedAt: opts.active ? null : iso(startMs + durationMin * MIN),
    plannedDurationSeconds: opts.plannedDurationSeconds ?? null,
    localDate: localDate(startMs),
    tzOffsetMinutes: tzOffsetMinutes(startMs),
    clientGeneratedId: uuid("c0000000", n),
    source: "manual",
    createdAt: iso(startMs),
    updatedAt: iso(startMs + durationMin * MIN),
    routineName: opts.routine?.name ?? null,
    routineNotes: opts.routine?.notes ?? null,
    sections: opts.sections ?? [],
    routineIsOneOff: false,
    exercises: exercisesOut,
  };
}

const W = (reps, weight, extra = {}) => ({ reps, weight, ...extra });
const WU = (reps, weight) => ({ reps, weight, type: "warmup" });
const BW = (reps) => ({ reps, weight: null });

// Day offsets back from today at ~6pm local; progressive loading.
const at = (daysAgo, hour = 18) => {
  const d = new Date(NOW - daysAgo * DAY);
  d.setUTCHours(hour + 5, 10, 0, 0); // ~local evening in Chicago (CDT = UTC-5)
  return d.getTime();
};

const [push, lower, pull] = routines;
const pushItems = push.items;
const pullItems = pull.items;
const lowerItems = lower.items;

function pushSession(n, daysAgo, bench, ohp, incline, lat, push2 = true, details = {}) {
  const sm = uuid("f3000000", n * 10 + 1), sa = uuid("f3000000", n * 10 + 2);
  return makeWorkout(n, at(daysAgo), 68, [
    { key: "bench_press", sectionId: sm, routineItem: pushItems[0], sets: [WU(8, 40), WU(5, 60), W(5, bench), W(5, bench), W(5, bench, { rpe: 8.5 })] },
    { key: "overhead_press", sectionId: sm, routineItem: pushItems[1], sets: [WU(5, 30), W(8, ohp), W(7, ohp), W(6, ohp)] },
    { key: "incline_db_press", sectionId: sa, routineItem: pushItems[2], sets: [W(10, incline), W(9, incline), W(8, incline)] },
    { key: "lateral_raise", sectionId: sa, routineItem: pushItems[3], sets: [W(15, lat), W(13, lat), W(12, lat)] },
    ...(push2 ? [{ key: "triceps_pushdown", sectionId: sa, superset: null, routineItem: { ...pushItems[4], supersetGroup: null }, sets: [W(12, 32.5), W(11, 32.5), W(10, 32.5)] }] : []),
  ], { ...details, routine: push, sections: [
    { id: sm, position: 0, name: "Main lifts", notes: "Full warm-up before the first working set.", addedInWorkout: false, timer: null, result: null, roundTimes: [] },
    { id: sa, position: 1, name: "Accessories", notes: null, addedInWorkout: false, timer: null, result: null, roundTimes: [] },
  ] });
}
function lowerSession(n, daysAgo, squat, rdl, legPress) {
  return makeWorkout(n, at(daysAgo), 74, [
    { key: "back_squat", routineItem: lowerItems[0], sets: [WU(5, 60), WU(3, 90), W(5, squat), W(5, squat), W(5, squat), W(5, squat), W(4, squat, { rpe: 9 })] },
    { key: "romanian_deadlift", routineItem: lowerItems[1], sets: [W(10, rdl), W(9, rdl), W(8, rdl)] },
    { key: "leg_press", routineItem: lowerItems[2], sets: [W(12, legPress), W(11, legPress), W(10, legPress)] },
    { key: "plank", routineItem: lowerItems[3], sets: [{ durationS: 60 }, { durationS: 50 }, { durationS: 45 }] },
  ], { routine: lower });
}
function pullSession(n, daysAgo, dl, pullups, row, pulldown) {
  return makeWorkout(n, at(daysAgo), 71, [
    { key: "deadlift", routineItem: pullItems[0], sets: [WU(5, 100), W(5, dl), W(4, dl), W(3, dl, { rpe: 9 })] },
    { key: "pull_up", routineItem: pullItems[1], sets: pullups.map(BW) },
    { key: "barbell_row", routineItem: pullItems[2], sets: [W(10, row), W(9, row), W(8, row)] },
    { key: "lat_pulldown", routineItem: pullItems[3], sets: [W(12, pulldown), W(11, pulldown), W(10, pulldown)] },
    { key: "barbell_curl", routineItem: pullItems[4], sets: [W(12, 30), W(10, 30), W(9, 30)] },
  ], { routine: pull });
}

// Oldest first (chronological; records are decided in this order: a tie stays with the earlier workout).
const byStart = (a, b) => a.startedAt.localeCompare(b.startedAt);
export const finished = [
  // Spec 17.2 AC33: workouts that hold NO records, so History and the summaries show the real range. A light push day
  // (every lift below the earlier best), a bench "volume day" (60 kg x 20 beats the best set volume but not the weight, and
  // 20 reps is past the e1RM formula's range: a volume-only record, which the summary hides and History does not count),
  // and a plank-only session (no record types, no volume).
  pushSession(10, 19, 70, 40, 22, 7),
  makeWorkout(11, at(9), 25, [{ key: "bench_press", sets: [W(20, 60), W(20, 60)] }], { title: "Bench volume day" }),
  makeWorkout(12, at(6), 12, [{ key: "plank", sets: [{ durationS: 45 }, { durationS: 40 }] }], { title: "Plank only" }),
  pushSession(1, 25, 77.5, 45, 24, 8),
  lowerSession(2, 23, 110, 90, 180),
  pullSession(3, 21, 145, [9, 8, 7, 6], 65, 55),
  pushSession(4, 18, 80, 45, 24, 10),
  lowerSession(5, 16, 115, 95, 190),
  pullSession(6, 14, 150, [10, 8, 8, 7], 67.5, 57.5),
  makeWorkout(7, at(11, 7), 32, [
    { key: "row_erg", sets: [{ distance: 2000, durationS: 478 }] },
    { key: "weighted_dip", sets: [W(8, 10), W(8, 10), W(6, 15)] },
    { key: "plank", sets: [{ durationS: 75 }, { durationS: 60 }] },
  ], { title: "Hotel gym", notes: "Only dumbbells to 25 kg. Short session." }),
  // Spec 18.0 AC49: the newest Push Day carries a title and two-line notes (the summary, the edit screen's Details panel).
  pushSession(8, 4, 82.5, 47.5, 26, 10, true, { title: "Heavy bench day", notes: "Shoulder felt tight on set 3.\nDropped the last lateral set." }),
  // Spec 18.0 AC49: a one-set workout, so deleting its set shows "Delete this whole workout instead?".
  makeWorkout(13, at(3), 9, [{ key: "bench_press", sets: [W(5, 60)] }], { title: "Quick single" }),
  // Spec 18.1 AC25: a finished workout of the three new types, in the middle of the list (so the first, latest and
  // newest-Push captures keep their workouts). Its records' previous values come from the workout 20 days back.
  makeWorkout(14, at(12), 24, [
    { key: "echo_bike", sets: [{ calories: 20 }, { calories: 25 }] },
    { key: "farmer_carry", sets: [{ weight: 24, distance: 40 }, { weight: 32, distance: 30 }] },
    { key: "sandbag_hold", sets: [{ weight: 20, durationS: 90 }, { weight: 20, durationS: 75 }] },
  ], { title: "Conditioning" }),
  // Spec 18.1 AC35: an earlier, lighter session, so each new-type chart has two points and the summary cards show gains.
  makeWorkout(15, at(20), 22, [
    { key: "echo_bike", sets: [{ calories: 15 }, { calories: 18 }] },
    { key: "farmer_carry", sets: [{ weight: 20, distance: 30 }] },
    { key: "sandbag_hold", sets: [{ weight: 16, durationS: 60 }] },
  ], { title: "Conditioning (light)" }),
  lowerSession(9, 2, 117.5, 95, 200),
].sort(byStart);

// The ACTIVE session: Push Day, started 38 minutes ago, part-way through.
const ACTIVE_N = 50;
const activeStart = NOW - 38 * MIN;
const WS_MAIN = uuid("f2000000", 1);
const WS_ACC = uuid("f2000000", 2);
export const active = makeWorkout(ACTIVE_N, activeStart, 0, [
  { key: "bench_press", routineItem: pushItems[0], sectionId: WS_MAIN, sets: [WU(8, 40), WU(5, 60), W(5, 85), W(5, 85, { rpe: 8.5 })] },
  { key: "overhead_press", routineItem: pushItems[1], sectionId: WS_MAIN, sets: [WU(5, 30)] },
  { key: "incline_db_press", routineItem: pushItems[2], sectionId: WS_ACC, sets: [] },
  { key: "lateral_raise", routineItem: pushItems[3], sectionId: WS_ACC, sets: [] },
  { key: "plank", routineItem: lowerItems[3], sectionId: WS_ACC, sets: [] },
], {
  active: true,
  routine: push,
  sections: [
    { id: WS_MAIN, position: 0, name: "Main lifts", notes: "Full warm-up before the first working set.", addedInWorkout: false, timer: null, result: null, roundTimes: [] },
    { id: WS_ACC, position: 1, name: "Accessories", notes: null, addedInWorkout: false, timer: null, result: null, roundTimes: [] },
  ],
});
// Active sets were logged at real times within the 38 minutes.
{
  let t = activeStart + 3 * MIN;
  for (const ex of active.exercises) for (const s of ex.sets) {
    t += 4 * MIN;
    s.completedAt = s.createdAt = s.updatedAt = iso(t);
  }
}

// Spec 17.1 AC57: every planned set logged, for the Finish-mode capture (the bar reads "Finish workout").
// Spec 18.0 AC49: the same live workout, back-dated two days with a "took" of 1 h (Change Time), so the
// header reads "Took 1 h" and the Finish dialogs say where it ends.
const plannedStart = at(2);
export const activePlanned = {
  ...active,
  startedAt: iso(plannedStart),
  localDate: localDate(plannedStart),
  tzOffsetMinutes: tzOffsetMinutes(plannedStart),
  plannedDurationSeconds: 3600,
};

export const activeDone = (() => {
  const done = structuredClone(active);
  let t = Date.parse(done.startedAt) + 30 * MIN;
  let n = 0;
  for (const ex of done.exercises) {
    for (let i = ex.sets.length; i < ex.plannedSets.length; i += 1) {
      const row = ex.plannedSets[i];
      const isDuration = ex.modalitySnapshot === "duration";
      const kg = row.weight === null ? null : row.weightUnit === "lb" ? row.weight * 0.45359237 : row.weight;
      t += MIN;
      n += 1;
      ex.sets.push({
        id: uuid("d9000000", n), workoutExerciseId: ex.id, clientGeneratedId: uuid("c9000000", n), setNumber: i + 1,
        setType: row.setType, reps: isDuration ? null : (row.repsLow ?? 10), weight: row.weight, weightUnit: row.weight === null ? null : row.weightUnit,
        weightKg: kg, distance: null, distanceUnit: null, distanceM: null, durationS: isDuration ? 45 : null, calories: null,
        rpe: null, isComplete: true, completedAt: iso(t), createdAt: iso(t), updatedAt: iso(t),
      });
    }
  }
  return done;
})();

/** Spec 10.5 AC26: the same all-logged session, started from the one-off (its Finish dialog shows the line). */
export const activeOneOff = { ...activeDone, routineName: CLASS.name, routineIsOneOff: true };

// Spec 18.1 AC25: a live workout with a current card of each new type and one planned carry.
const newTypesStart = NOW - 15 * MIN;
const CARRY_PLAN = [
  { setType: "working", repsLow: null, repsHigh: null, weight: 24, weightUnit: "kg" },
  { setType: "working", repsLow: null, repsHigh: null, weight: 32, weightUnit: "kg" },
];
export const activeNewTypes = makeWorkout(52, newTypesStart, 0, [
  { key: "echo_bike", sets: [{ calories: 20 }] },
  { key: "farmer_carry", routineItem: { targetSets: 2, targetRepsLow: null, targetRepsHigh: null, targetRpe: null, restSeconds: 120, supersetGroup: null, notes: null, sets: CARRY_PLAN }, sets: [] },
  { key: "sandbag_hold", sets: [] },
], { active: true });

// Spec 10.6 AC28: a live workout with a copied section (with its note), a section added during the workout (empty),
// a superset in the copied section, and a loose Rowing Machine card logged before any section existed.
const AS_STRENGTH = uuid("f2000000", 3);
const AS_COOLDOWN = uuid("f2000000", 4);
const sectionsStart = NOW - 25 * MIN;
export const activeSections = makeWorkout(51, sectionsStart, 0, [
  { key: "back_squat", sectionId: AS_STRENGTH, superset: 1, sets: [W(5, 100)] },
  { key: "barbell_row", sectionId: AS_STRENGTH, superset: 1, sets: [] },
  { key: "row_erg", sets: [{ distance: 1000, durationS: 240 }] },
], {
  active: true,
  sections: [
    { id: AS_STRENGTH, position: 0, name: "Strength", notes: "EMOM 10 min: 5 reps on the minute", addedInWorkout: false, timer: null, result: null, roundTimes: [] },
    { id: AS_COOLDOWN, position: 1, name: "Cooldown", notes: "Easy stretching, 5 min", addedInWorkout: true, timer: null, result: null, roundTimes: [] },
  ],
});

// Spec 10.7 AC63 (Phase B): workouts with timed sections, from the Conditioning routine. Kept out of `finished` and
// `active` so every earlier capture is unchanged; captures 96–98 serve them on their own.
const TIMED_ROUNDS = [221, 218, 210, 205, 208].map((seconds, i) => ({ round: i + 1, seconds }));
const timedSections = (ids, main, finisher) => [
  { id: ids[0], position: 0, name: "Main", notes: "Rest what's left of each round.", addedInWorkout: false, timer: TIMED.sections[0].timer, ...main },
  { id: ids[1], position: 1, name: "Finisher", notes: null, addedInWorkout: false, timer: TIMED.sections[1].timer, ...finisher },
];
const FT_MAIN = uuid("f2000000", 5);
const FT_FIN = uuid("f2000000", 6);
/** A finished Conditioning day: Main with all five round times, Finisher with a result and two readings. */
export const finishedTimed = makeWorkout(16, at(1), 40, [
  { key: "back_squat", sectionId: FT_MAIN, superset: 1, sets: [W(5, 80), W(5, 80), W(5, 80), W(5, 80), W(5, 80)] },
  { key: "barbell_row", sectionId: FT_MAIN, superset: 1, sets: [W(8, 50), W(8, 50), W(8, 50), W(8, 50), W(8, 50)] },
  { key: "lateral_raise", sectionId: FT_FIN, superset: 2, sets: [W(12, 8), W(12, 8)] },
  { key: "romanian_deadlift", sectionId: FT_FIN, superset: 2, sets: [W(10, 60), W(10, 60)] },
], {
  routine: TIMED,
  sections: timedSections([FT_MAIN, FT_FIN], { result: null, roundTimes: TIMED_ROUNDS }, {
    result: { rounds: 5, reps: 7, capped: false, finishSeconds: null },
    roundTimes: [{ round: 1, seconds: 140 }, { round: 2, seconds: 305 }],
  }),
});
// Spec 17.6 AC20: two summaries for the record ledger, kept out of `finished` (so History, `latestFinished` and the
// computed records are unchanged) and served on their own with hand-written records (`ledgerRecords`).
/** Seven weighted lifts that each beat a record: the ledger collapses to three behind "Show all 7 lifts". */
export const finishedManyLifts = makeWorkout(40, at(3, 7), 62, [
  { key: "bench_press", sets: [W(5, 85)] },
  { key: "overhead_press", sets: [W(6, 47.5)] },
  { key: "incline_db_press", sets: [W(8, 28)] },
  { key: "lateral_raise", sets: [W(12, 12)] },
  { key: "triceps_pushdown", sets: [W(10, 35)] },
  { key: "barbell_row", sets: [W(8, 72.5)] },
  { key: "lat_pulldown", sets: [W(10, 62.5)] },
], { title: "Heavy everything" });
/** Two lifts that beat records and two logged for the first time: a panel, then two quiet lines. */
export const finishedMixed = makeWorkout(41, at(3, 10), 55, [
  { key: "back_squat", sets: [W(5, 125)] },
  { key: "romanian_deadlift", sets: [W(8, 105)] },
  { key: "leg_press", sets: [W(10, 180)] },
  { key: "barbell_curl", sets: [W(10, 32.5)] },
], { title: "New program day" });
const ledgerRecord = (w, i, type, value, previousValue) => {
  const we = w.exercises[i];
  const s = we.sets[0];
  return { exerciseId: we.exerciseId, sourceExerciseId: we.exerciseId, exerciseName: we.exerciseNameSnapshot, recordType: type, value, unit: "kg", previousValue, sourceSetId: s.id, workoutId: w.id, achievedAt: s.completedAt, localDate: w.localDate, atWeightKg: null };
};
// Epley, as `computeRecords` uses it, rounded to 2 decimals (that helper is declared further down).
const e1rmOf = (w, i) => {
  const set = w.exercises[i].sets[0];
  return Math.round(set.weightKg * (1 + set.reps / 30) * 100) / 100;
};
// Spec 07.5 AC40: summaries for most reps at a weight, served like the two above.
/** A beaten rep record: 12 → 14 at 32.5 kg (27e). */
export const finishedRepsAtWeight = makeWorkout(42, at(3, 12), 35, [{ key: "incline_db_press", sets: [W(14, 32.5)] }], { title: "Dumbbell day" });
/** One lift with reps records at two weights, from two sets (27f). */
export const finishedRepsTwoWeights = makeWorkout(43, at(3, 13), 40, [{ key: "bench_press", sets: [W(9, 85), W(11, 80)] }], { title: "Bench back-off" });
/** A beaten heaviest beside a first time at a weight, which adds nothing (27g). */
export const finishedRepsFirstTime = makeWorkout(44, at(3, 14), 45, [{ key: "back_squat", sets: [W(3, 135), W(8, 102.5)] }], { title: "Squat top single" });
/** 70 lb × 14 logged in lb, for the lb account (27h). */
export const finishedRepsLb = makeWorkout(45, at(3, 15), 30, [{ key: "barbell_curl", sets: [W(14, 70, { unit: "lb" })] }], { title: "Curl day" });
export const repsLedgerWorkouts = [finishedRepsAtWeight, finishedRepsTwoWeights, finishedRepsFirstTime, finishedRepsLb];
const repsLedgerRecord = (w, i, value, previousValue, j = 0) => {
  const s = w.exercises[i].sets[j];
  return { ...ledgerRecord(w, i, "max_reps_at_weight", value, previousValue), unit: "reps", sourceSetId: s.id, achievedAt: s.completedAt, atWeightKg: s.weightKg };
};
export const ledgerRecords = [
  ...finishedManyLifts.exercises.flatMap((we, i) => [
    ledgerRecord(finishedManyLifts, i, "heaviest_weight", we.sets[0].weightKg, we.sets[0].weightKg - 2.5),
    // The first two lifts also beat their est. 1-rep max (from the same set, so one "from your …" line).
    ...(i < 2 ? [ledgerRecord(finishedManyLifts, i, "best_est_1rm", e1rmOf(finishedManyLifts, i), e1rmOf(finishedManyLifts, i) - 3)] : []),
  ]),
  // Spec 07.5 AC40: two of the seven also beat their reps at that weight (27a, 27b with the new rows).
  repsLedgerRecord(finishedManyLifts, 1, 6, 5),
  repsLedgerRecord(finishedManyLifts, 3, 12, 10),
  ledgerRecord(finishedMixed, 0, "heaviest_weight", 125, 120),
  ledgerRecord(finishedMixed, 0, "best_est_1rm", e1rmOf(finishedMixed, 0), e1rmOf(finishedMixed, 0) - 4),
  ledgerRecord(finishedMixed, 1, "heaviest_weight", 105, 100),
  ledgerRecord(finishedMixed, 2, "heaviest_weight", 180, null),
  ledgerRecord(finishedMixed, 3, "heaviest_weight", 32.5, null),
  repsLedgerRecord(finishedRepsAtWeight, 0, 14, 12),
  repsLedgerRecord(finishedRepsTwoWeights, 0, 9, 7, 0),
  repsLedgerRecord(finishedRepsTwoWeights, 0, 11, 10, 1),
  ledgerRecord(finishedRepsFirstTime, 0, "heaviest_weight", 135, 132.5),
  repsLedgerRecord(finishedRepsFirstTime, 0, 8, null, 1),
  repsLedgerRecord(finishedRepsLb, 0, 14, 12),
];

/**
 * Spec 07.5 AC39, AC40: Dumbbell Lateral Raise's page reads eight per-weight rows (the five newest show, then Show all
 * 8 weights). Served only to that exercise's own records read (`?exerciseId=`), in place of its computed rows, so the
 * Records view, History and every summary keep the computed records.
 */
const LATERAL_WEIGHTS = [3, 4, 5, 6, 7, 8, 9, 10]; // at or under its heaviest weight (10 kg)
export const lateralRaiseRepsRecords = LATERAL_WEIGHTS.map((weightKg, i) => {
  const daysAgo = [40, 12, 33, 5, 26, 8, 19, 2][i];
  return {
    exerciseId: exByKey.lateral_raise.id,
    sourceExerciseId: exByKey.lateral_raise.id,
    exerciseName: exByKey.lateral_raise.name,
    recordType: "max_reps_at_weight",
    value: 20 - i,
    unit: "reps",
    previousValue: i % 3 === 0 ? null : 18 - i,
    sourceSetId: uuid("d9000000", i + 1),
    workoutId: uuid("f9000000", i + 1),
    achievedAt: iso(at(daysAgo)),
    localDate: localDate(at(daysAgo)),
    atWeightKg: weightKg,
  };
});

const AT_MAIN = uuid("f2000000", 7);
const AT_FIN = uuid("f2000000", 8);
/** A live Conditioning workout: Main has three round times logged (so changing its format asks first). */
export const activeTimed = makeWorkout(53, NOW - 20 * MIN, 0, [
  { key: "back_squat", sectionId: AT_MAIN, superset: 1, sets: [W(5, 80), W(5, 80), W(5, 80)] },
  { key: "barbell_row", sectionId: AT_MAIN, superset: 1, sets: [W(8, 50), W(8, 50), W(8, 50)] },
  { key: "lateral_raise", sectionId: AT_FIN, superset: 2, sets: [] },
  { key: "romanian_deadlift", sectionId: AT_FIN, superset: 2, sets: [] },
], {
  active: true,
  routine: TIMED,
  sections: timedSections([AT_MAIN, AT_FIN], { result: null, roundTimes: TIMED_ROUNDS.slice(0, 3) }, { result: null, roundTimes: [] }),
});

// ---------------------------------------------------------------- records + progress
const epley = (w, r) => (r === 1 ? w : r >= 1 && r <= 12 ? w * (1 + r / 30) : null);
const round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

function computeRecords() {
  const best = new Map(); // `${exId}|${type}` -> {value, prev, set, workout, we}
  for (const w of finished) {
    for (const we of w.exercises) {
      for (const s of we.sets) {
        if (s.setType !== "working") continue;
        const cands = [];
        if (we.modalitySnapshot === "weight_reps" || we.modalitySnapshot === "weighted_bodyweight") {
          if (s.weightKg > 0) {
            cands.push(["heaviest_weight", s.weightKg, "kg"]);
            const e = epley(s.weightKg, s.reps);
            if (e) cands.push(["best_est_1rm", round(e), "kg"]);
            if (s.reps > 0) cands.push(["best_set_volume", round(s.weightKg * s.reps), "kg_reps"]);
          }
        } else if (we.modalitySnapshot === "bodyweight_reps" && s.reps > 0) {
          cands.push(["max_reps", s.reps, "reps"]);
        } else if (we.modalitySnapshot === "calories" && s.calories >= 1) {
          // Spec 18.1 AC35: the three new types, as Spec 05.3 §6.2 decides them.
          cands.push(["max_calories", s.calories, "cal"]);
        } else if (we.modalitySnapshot === "weight_distance" && s.distanceM > 0) {
          if (s.weightKg > 0) cands.push(["heaviest_weight", s.weightKg, "kg"]);
          cands.push(["max_distance", s.distanceM, "m"]);
        } else if (we.modalitySnapshot === "weight_duration" && s.durationS >= 1) {
          if (s.weightKg > 0) cands.push(["heaviest_weight", s.weightKg, "kg"]);
          cands.push(["max_duration", s.durationS, "s"]);
        }
        for (const [type, value, unit] of cands) {
          // Keyed by the lineage root, as core's records are (minor 688).
          const k = `${rootOf(we.exerciseId)}|${type}`;
          const cur = best.get(k);
          if (!cur || value > cur.value) {
            best.set(k, { type, value, unit, prev: cur ? cur.value : null, s, w, we });
          }
        }
      }
    }
  }
  return [...best.values()].map((b) => ({
    exerciseId: rootOf(b.we.exerciseId),
    sourceExerciseId: b.we.exerciseId,
    exerciseName: b.we.exerciseNameSnapshot,
    recordType: b.type,
    value: b.value,
    unit: b.unit,
    previousValue: b.prev,
    sourceSetId: b.s.id,
    workoutId: b.w.id,
    achievedAt: b.s.completedAt,
    localDate: b.w.localDate,
    atWeightKg: null,
  }));
}
/**
 * Spec 07.5 §6.1, as `@sin/core`'s `repsAtWeightRecords` decides it: per lift and exact weight, over workouts in time
 * order, a workout's best working set at a weight (its earliest) holds the record if it beats every earlier workout's
 * reps there; a holder under 6 reps is dropped, but still counts as the number to beat (5 → 7).
 */
function repsAtWeightRecords() {
  const running = new Map(); // `${exerciseId}|${weightKg}` -> best reps so far
  const holder = new Map();
  for (const w of [...finished].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    const best = new Map();
    for (const we of w.exercises) {
      if (we.modalitySnapshot !== "weight_reps" && we.modalitySnapshot !== "weighted_bodyweight") continue;
      for (const s of we.sets) {
        if (s.setType !== "working" || !(s.weightKg > 0) || !(s.reps > 0)) continue;
        // Keyed by the lineage root, as core's records are (minor 688).
        const k = `${rootOf(we.exerciseId)}|${s.weightKg}`;
        if (s.reps > (best.get(k)?.reps ?? 0)) best.set(k, { reps: s.reps, s, w, we });
      }
    }
    for (const [k, b] of best) {
      const prev = running.get(k) ?? null;
      if (prev === null || b.reps > prev) {
        holder.set(k, { ...b, prev });
        running.set(k, b.reps);
      }
    }
  }
  return [...holder.values()]
    .filter((h) => h.reps >= 6)
    .map((h) => ({
      exerciseId: rootOf(h.we.exerciseId),
      sourceExerciseId: h.we.exerciseId,
      exerciseName: h.we.exerciseNameSnapshot,
      recordType: "max_reps_at_weight",
      value: h.reps,
      unit: "reps",
      previousValue: h.prev,
      sourceSetId: h.s.id,
      workoutId: h.w.id,
      achievedAt: h.s.completedAt,
      localDate: h.w.localDate,
      atWeightKg: h.s.weightKg,
    }));
}
export const records = [...computeRecords(), ...repsAtWeightRecords()];

export function progressFor(exerciseId) {
  const points = [];
  for (const w of finished) {
    const wes = w.exercises.filter((we) => we.exerciseId === exerciseId);
    if (wes.length === 0) continue;
    let top = null, e1 = null, vol = 0, reps = null, cal = null, dist = null, dur = null;
    for (const we of wes) for (const s of we.sets) {
      if (s.setType !== "working") continue;
      if (we.modalitySnapshot === "bodyweight_reps") { reps = Math.max(reps ?? 0, s.reps ?? 0) || null; continue; }
      // Spec 18.1 AC35: the new types' series, from the same per-set rules as the records above.
      if (we.modalitySnapshot === "calories") { if (s.calories >= 1) cal = Math.max(cal ?? 0, s.calories); continue; }
      if (we.modalitySnapshot === "weight_distance") {
        if (s.distanceM > 0) { dist = Math.max(dist ?? 0, s.distanceM); if (s.weightKg > 0) top = Math.max(top ?? 0, s.weightKg); }
        continue;
      }
      if (we.modalitySnapshot === "weight_duration") {
        if (s.durationS >= 1) { dur = Math.max(dur ?? 0, s.durationS); if (s.weightKg > 0) top = Math.max(top ?? 0, s.weightKg); }
        continue;
      }
      if (!(s.weightKg > 0) || !(s.reps > 0)) continue;
      top = Math.max(top ?? 0, s.weightKg);
      const e = epley(s.weightKg, s.reps);
      if (e) e1 = Math.max(e1 ?? 0, round(e));
      vol += s.weightKg * s.reps;
    }
    points.push({
      workoutId: w.id, localDate: w.localDate, startedAt: w.startedAt,
      topSetWeight: top, bestE1rm: e1, totalVolume: vol > 0 ? round(vol) : null, maxReps: reps,
      maxCalories: cal, maxDistance: dist, maxDuration: dur,
    });
  }
  return { exerciseId, points };
}

export function summaryOf(w) {
  const working = w.exercises.flatMap((we) => we.sets.filter((s) => s.setType === "working"));
  const vol = working.reduce((a, s) => a + (s.weightKg && s.reps ? s.weightKg * s.reps : 0), 0);
  // Summaries carry no sections, routine notes or one-off flag; drop them from the detail shape.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { exercises: exs, sections, routineNotes, routineIsOneOff, ...base } = w;
  return {
    ...base,
    exerciseCount: exs.length,
    exerciseNames: exs.slice(0, 3).map((e) => e.exerciseNameSnapshot),
    workingSetCount: working.length,
    totalVolume: vol > 0 ? round(vol) : null,
    // Spec 07.3: the served count excludes set-volume records.
    recordCount: liftsWithBeatenRecords(records.filter((r) => r.workoutId === w.id)), // Spec 07.6: lifts, as the API counts
    // Spec 09.5 AC25: the timed sections in position order, each scored by @sin/core's `sectionScore`.
    timedSections: sections
      .filter((s) => s.timer !== null)
      .sort((a, b) => a.position - b.position)
      .map((s) => ({ id: s.id, position: s.position, name: s.name, timer: s.timer, score: sectionScore(s) })),
  };
}

export const history = {
  items: [...finished].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).map(summaryOf),
  next: null,
};

/** Spec 10.7 capture 98: History with the finished Conditioning day among the rows. */
export const historyTimed = {
  items: [...finished, finishedTimed].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).map(summaryOf),
  next: null,
};

export const ids = {
  PUSH_ID, LOWER_ID, PULL_ID,
  bench: exByKey.bench_press.id,
  squat: exByKey.back_squat.id,
  pullUp: exByKey.pull_up.id,
  lateralRaise: exByKey.lateral_raise.id,
  latestFinished: finished[finished.length - 1].id,
  // The newest Push Day (it holds records with gains: a lead card plus chips).
  latestPush: [...finished].reverse().find((w) => w.routineName === push.name).id,
  // Spec 17.2 AC40 states: the first workout (every record is a first record, many cards), and three without records.
  firstWorkout: finished[0].id,
  noRecords: finished.find((w) => w.title === null && w.routineName === push.name && w.exercises[0].sets.some((s) => s.weight === 70)).id,
  volumeOnly: finished.find((w) => w.title === "Bench volume day").id,
  plankOnly: finished.find((w) => w.title === "Plank only").id,
  oneSet: finished.find((w) => w.title === "Quick single").id,
  conditioning: finished.find((w) => w.title === "Conditioning").id,
  echoBike: exByKey.echo_bike.id,
  // Spec 18.2 AC27: the never-logged own exercise, the copy of a logged built-in, and the one the deleted capture hides.
  pushPress: exercises.find((e) => e.name === "Push Press").id,
  rowingCopy: exercises.find((e) => e.name === "Rowing Machine (mine)").id,
  curl: exByKey.barbell_curl.id,
  farmerCarry: exByKey.farmer_carry.id,
  sandbagHold: exByKey.sandbag_hold.id,
  activeId: active.id,
};

export const allWorkouts = [...finished, active];

/** The routines (the one-off class among them) as they read once the lifter swapped Bench Press for the copy. */
export const routinesWithBenchCopy = [CLASS, ...routines].map((r) => ({
  ...r,
  items: r.items.map((i) => (i.exerciseId === benchCopy.forkedFromExerciseId ? { ...i, exerciseId: benchCopy.id } : i)),
}));

/** `GET /v1/exercises/{id}/routines` (Spec 03.4 §5.3): exact id, ordered by lower(name), then id. */
export function routinesUsing(id, list = [CLASS, ...routines]) {
  return {
    routines: list
      .filter((r) => r.items.some((i) => i.exerciseId === id))
      .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id))
      .map((r) => ({ id: r.id, name: r.name, oneOffUntil: r.oneOffUntil })),
  };
}

/** `GET /v1/exercises/usage` (Spec 03.4 §5.2): the latest local date per lineage root, live workouts included. */
export function usage() {
  const last = new Map();
  for (const w of allWorkouts) {
    for (const we of w.exercises) {
      if (we.sets.length === 0) continue;
      const root = rootOf(we.exerciseId);
      if (!last.has(root) || last.get(root) < w.localDate) last.set(root, w.localDate);
    }
  }
  return {
    exercises: [...last]
      .map(([rootId, lastLoggedOn]) => ({ rootId, lastLoggedOn }))
      .sort((a, b) => b.lastLoggedOn.localeCompare(a.lastLoggedOn) || a.rootId.localeCompare(b.rootId)),
  };
}

/** The payloads to check, as [name, schemaExportName, value]. Validated in the browser against
 * @sin/core's TypeScript source (served by the harness Vite server), so a stale dist can't fool it. */
export function payloadChecks() {
  return [
    ["me", "MeSchema", me],
    ["exercises", "ExercisesResponse", { exercises, syncToken: "1.100" }],
    ["muscle-groups", "MuscleGroupsResponse", { muscleGroups }],
    ["equipment", "EquipmentResponse", { equipment }],
    ["routines", "RoutineListResponseSchema", { routines }],
    ["routines with the one-off", "RoutineListResponseSchema", { routines: [CLASS, ...routines] }],
    ["routines with the timed one", "RoutineListResponseSchema", { routines: [TIMED, ...routines] }],
    ["history", "WorkoutHistoryResponseSchema", history],
    ["history with the timed day", "WorkoutHistoryResponseSchema", historyTimed],
    ["finished, timed sections", "WorkoutDetailSchema", finishedTimed],
    ["finished, seven record lifts", "WorkoutDetailSchema", finishedManyLifts],
    ["finished, mixed records", "WorkoutDetailSchema", finishedMixed],
    ["ledger records", "PersonalRecordsResponseSchema", { records: ledgerRecords }],
    ...repsLedgerWorkouts.map((w) => [`finished, reps at a weight (${w.title})`, "WorkoutDetailSchema", w]),
    ["lateral raise, eight weights", "PersonalRecordsResponseSchema", { records: lateralRaiseRepsRecords }],
    ["me in lb", "MeSchema", { ...me, unitPreference: "lb" }],
    ["active, timed sections", "WorkoutDetailSchema", activeTimed],
    ["records", "PersonalRecordsResponseSchema", { records }],
    ["exercise usage", "ExerciseUsageResponseSchema", usage()],
    ["600 exercises", "ExercisesResponse", { exercises: manyExercises(600), syncToken: "1.100" }],
    ["exercises with the bench copy", "ExercisesResponse", { exercises: [...exercises, benchCopy], syncToken: "1.100" }],
    ["routines using the bench copy", "ExerciseRoutinesResponseSchema", routinesUsing(benchCopy.id, routinesWithBenchCopy)],
    ["routines using none", "ExerciseRoutinesResponseSchema", routinesUsing(ids.pushPress)],
    ["routines with the bench copy", "RoutineListResponseSchema", { routines: routinesWithBenchCopy }],
    ...allWorkouts.map((w) => [`workout ${w.id}`, "WorkoutDetailSchema", w]),
    ["active, all planned logged", "WorkoutDetailSchema", activeDone],
    ["active, from a one-off", "WorkoutDetailSchema", activeOneOff],
    ["active, back-dated with a took", "WorkoutDetailSchema", activePlanned],
    ["active, with workout sections", "WorkoutDetailSchema", activeSections],
    ["active, the three new types", "WorkoutDetailSchema", activeNewTypes],
    ...exercises.map((e) => [`progress ${e.name}`, "ProgressSeriesSchema", progressFor(e.id)]),
    ["hevy status", "HevyStatusSchema", hevyStatus],
    ["hevy user info", "HevyUserInfoSchema", hevyUserInfo],
    ["hevy mapping", "HevyMappingSchema", hevyMapping],
    ["hevy mapping, no markers", "HevyMappingSchema", hevyMappingNoMarkers],
    ["hevy templates page", "HevyTemplatePageSchema", { page: 1, page_count: 1, exercise_templates: hevyTemplates }],
    // Spec 20.1: the import's reads and the dry run's answer.
    ["hevy workout count", "HevyWorkoutCountSchema", { workout_count: hevyWorkouts.length }],
    ["hevy folders page", "HevyFolderPageSchema", hevyPage(hevyFolders, "routine_folders", 1)],
    ["hevy routines page", "HevyRoutinePageSchema", hevyPage(hevyRoutines, "routines", 1)],
    ["hevy workouts page", "HevyWorkoutPageSchema", hevyPage(hevyWorkouts, "workouts", 1)],
    // Spec 20.2: the link states, a begin, a created workout.
    ["hevy link none", "HevyLinkStateSchema", hevyLinkOf("none")],
    ["hevy link sent", "HevyLinkStateSchema", hevyLinkOf("sent")],
    ["hevy link imported, changed", "HevyLinkStateSchema", hevyLinkOf("changed", "imported")],
    ["hevy begin", "HevyLinkBeginSchema", hevyBegin],
    ["hevy created workout", "HevyCreateWorkoutReplySchema", { workout: [hevyCreatedWorkout] }],
    ["hevy import dry run", "HevyImportResponseSchema", hevyDryRun({ dryRun: true, workouts: hevyWorkouts.map((w) => ({ hevyWorkoutId: w.id, exercises: w.exercises.map((e) => ({ sets: e.sets })) })) })],
  ];
}

// Spec 20.0: the harness user is the owner, so the status answers `enabled`.
export const hevyStatus = { enabled: true, pairCount: 0, linkCount: 0, recordsStale: false };
/** The key the fake Hevy accepts; any other key gets a 401. */
export const hevyGoodKey = "5ec7e7a1-0b5e-4c3d-9a8f-1234deadbeef";
export const hevyBadKey = "0b0b0b0b-1111-4222-8333-44445555cafe";
export const hevyUserInfo = {
  data: { id: "9c465af3-de7d-42bc-9c7c-f0170396358b", username: "carol_lifts", name: "Carol", url: "https://hevy.com/user/carol_lifts", is_pro: true },
};

// Spec 20.0 Phase B: the owner's mapping (about a dozen pairs: a calories pair, an assisted pair, a skip, both
// placeholders, one whose exercise was deleted, and one Accessory rule) and the Hevy templates behind it.
const hevyTemplate = (id, title, type, muscle = "chest", equipment = "barbell") => ({
  id, title, type, is_custom: false, primary_muscle_group: muscle, secondary_muscle_groups: [], equipment,
});
export const hevyTemplates = [
  hevyTemplate("H-BENCH", "Bench Press (Barbell)", "weight_reps"),
  hevyTemplate("H-BENCH-CG", "Bench Press - Close Grip (Barbell)", "weight_reps"),
  hevyTemplate("H-SQUAT", "Squat (Barbell)", "weight_reps", "quadriceps"),
  hevyTemplate("H-PULL", "Assisted Pull Up", "bodyweight_assisted_reps", "lats", "machine"),
  hevyTemplate("H-ECHO", "Echo Bike (calories)", "reps_only", "cardio", "machine"),
  hevyTemplate("H-CURL", "Bicep Curl (Barbell)", "weight_reps", "biceps"),
  hevyTemplate("H-CARRY", "Farmers Walk", "short_distance_weight", "full_body", "dumbbell"),
  hevyTemplate("H-STRETCH", "Stretching", "duration", "other", "none"),
  hevyTemplate("H-FOAM", "Foam Rolling", "duration", "other", "none"),
  hevyTemplate("H-WARM", "Warmup", "reps_only", "other", "none"),
  hevyTemplate("H-WORK", "workout", "reps_only", "other", "none"),
  hevyTemplate("H-ROW", "Seated Row (Cable)", "weight_reps", "upper_back", "machine"),
];
const pairOf = (templateId, role, exerciseId = null, extra = {}) => {
  const t = hevyTemplates.find((x) => x.id === templateId);
  return {
    hevyTemplateId: t.id, hevyTitle: t.title, hevyType: t.type, role, exerciseId,
    exerciseActive: exerciseId === null ? null : true, measureRule: null, exportAs: false, ...extra,
  };
};
export const hevyMapping = {
  pairs: [
    pairOf("H-BENCH", "exercise", ids.bench, { exportAs: true }),
    pairOf("H-BENCH-CG", "exercise", ids.bench),
    pairOf("H-SQUAT", "exercise", ids.squat, { exportAs: true }),
    pairOf("H-PULL", "exercise", ids.pullUp, { measureRule: "assist_weight_ignored", exportAs: true }),
    pairOf("H-ECHO", "exercise", ids.echoBike, { measureRule: "calories_as_reps", exportAs: true }),
    pairOf("H-CURL", "exercise", ids.curl, { exerciseActive: false, exportAs: true }),
    pairOf("H-CARRY", "exercise", ids.farmerCarry, { exportAs: true }),
    pairOf("H-STRETCH", "skip"),
    pairOf("H-FOAM", "skip"),
    pairOf("H-WARM", "warmup_placeholder"),
    pairOf("H-WORK", "workout_placeholder"),
  ],
  sectionRules: [{ name: "Accessory", treatment: "notes_on_first" }],
};
/** The same mapping with no section markers, so the card offers "Choose them". */
export const hevyMappingNoMarkers = { ...hevyMapping, pairs: hevyMapping.pairs.filter((p) => !p.role.endsWith("_placeholder")) };
/** The file the load-preview capture reads: one line Hevy doesn't know, one calories line with no rule. */
export const hevyMappingCsv = [
  "kind,hevy_id,hevy_title,sin_id,sin_name,rule,export_as",
  `exercise,H-BENCH,,${ids.bench},,,yes`,
  `exercise,H-ECHO,,${ids.echoBike},,,`,
  `exercise,,Landmine Press,,Push Press,,`,
  "skip,H-STRETCH,,,,,",
  "placeholder,H-WARM,,,,warmup,",
].join("\r\n");


// Spec 20.1 Phase A: what the import reads from Hevy. Two folders and a loose routine (one named like a SIN routine),
// 24 workouts newest first (Seated Row is in no pair, so the names step has a card), and the dry run's answer.
export const hevyFolders = [
  { id: 11, index: 1, title: "Accessories" },
  { id: 10, index: 0, title: "Push Pull" },
];
const hevyRoutineOf = (id, title, folderId, templateIds) => ({
  id, title, folder_id: folderId,
  exercises: templateIds.map((t, index) => ({ index, title: hevyTemplates.find((x) => x.id === t).title, exercise_template_id: t, notes: null, superset_id: null, rest_seconds: 90, sets: [{ index: 0, type: "normal", weight_kg: 60, reps: 8 }] })),
});
export const hevyRoutines = [
  hevyRoutineOf("HR-PUSH", "Push A", 10, ["H-BENCH", "H-BENCH-CG"]),
  hevyRoutineOf("HR-PULL", "Pull A", 10, ["H-PULL", "H-ROW"]),
  hevyRoutineOf("HR-ARMS", "Arms", 11, ["H-CURL"]),
  hevyRoutineOf("HR-COND", "Conditioning", null, ["H-ECHO", "H-CARRY"]),
];
const HEVY_DAY = 24 * 60 * 60 * 1000;
const HEVY_NEWEST = Date.parse("2026-10-27T17:00:00Z");
const hevySet = (index, weight, reps) => ({ index, type: "normal", weight_kg: weight, reps, distance_meters: null, duration_seconds: null, rpe: null, custom_metric: null });
export const hevyWorkouts = Array.from({ length: 24 }, (_, i) => {
  const start = HEVY_NEWEST - i * 2 * HEVY_DAY;
  const lineup = i % 3 === 0 ? ["H-WARM", "H-BENCH", "H-ROW"] : i % 3 === 1 ? ["H-SQUAT", "H-CURL"] : ["H-ECHO", "H-CARRY"];
  return {
    id: `HW-${String(i).padStart(3, "0")}`,
    title: i === 5 ? "   " : i === 7 ? "<b>Late</b> session" : `Session ${24 - i}`,
    description: null,
    start_time: new Date(start).toISOString(),
    end_time: new Date(start + 70 * 60 * 1000).toISOString(),
    exercises: lineup.map((t, index) => ({ index, title: hevyTemplates.find((x) => x.id === t).title, exercise_template_id: t, notes: null, superset_id: null, sets: [hevySet(0, 60 + i, 8), hevySet(1, 60 + i, 8)] })),
  };
});
const HEVY_PAGE = 10;
export const hevyPage = (list, field, page) => ({
  page,
  page_count: Math.max(1, Math.ceil(list.length / HEVY_PAGE)),
  [field]: list.slice((page - 1) * HEVY_PAGE, page * HEVY_PAGE),
});

/** Spec 20.1 Phase B: the real run's answer: the dry run's outcomes, each `create` with the workout it wrote. */
export function hevyRealRun(body) {
  const { results } = hevyDryRun(body);
  return {
    dryRun: false,
    results: results.map((r, i) => (r.outcome === "create" ? { ...r, workoutId: `00000000-0000-4000-8000-${String(900 + i).padStart(12, "0")}` } : r)),
  };
}

/** The dry run's answer for a batch body: a duplicate, an already-imported, a rejected and a dropped-sets workout. */
export function hevyDryRun(body) {
  const results = body.workouts.map((w) => {
    const n = Number(w.hevyWorkoutId.slice(3));
    const sets = w.exercises.reduce((k, e) => k + e.sets.length, 0);
    const base = { hevyWorkoutId: w.hevyWorkoutId, workoutId: null, matchedWorkoutId: null, unpaired: [], drops: [], notices: [], exerciseCount: w.exercises.length, setCount: sets };
    if (n === 2) return { ...base, outcome: "duplicate", matchedWorkoutId: "00000000-0000-4000-8000-0000000000d1" };
    if (n === 4) return { ...base, outcome: "already_imported" };
    if (n === 5 || n === 7) return { ...base, outcome: "rejected" };
    if (n === 10) return { ...base, outcome: "create", drops: [{ code: "set_out_of_range", count: 1 }] };
    return { ...base, outcome: "create" };
  });
  return { dryRun: body.dryRun, results };
}

// ---- Spec 20.2: Send to Hevy ----

/** A workout's Hevy link in one of its states (`sent` / `changed` carry the Hevy id, the origin and the sync time). */
export function hevyLinkOf(state, origin = "sent") {
  const linked = state === "sent" || state === "changed";
  return { state, hevyWorkoutId: linked ? "HW-SENT-1" : null, origin: linked ? origin : null, syncedAt: linked ? "2026-10-27T19:10:00.000Z" : null };
}
/** A begin's answer: a fresh claim to create. */
export const hevyBegin = { mode: "create", hevyWorkoutId: null, staleClaim: false, fingerprint: `v1:${"0".repeat(64)}` };
/** Hevy's answer to a create. */
export const hevyCreatedWorkout = { id: "HW-SENT-1", title: "Lower A", start_time: "2026-10-27T17:00:00Z", end_time: "2026-10-27T18:10:00Z", exercises: [] };
/** The Hevy type a send pairs each modality in the captured workouts with. */
const SEND_TYPE = { weight_reps: "weight_reps", duration: "duration", reps_only: "reps_only", bodyweight_reps: "bodyweight_reps" };
/** A mapping that pairs every exercise of `workout` (so a send builds), each to its own Hevy template. */
export function hevyMappingFor(workout) {
  const byExercise = new Map(workout.exercises.map((e) => [e.exerciseId, e.modalitySnapshot]));
  return {
    pairs: [...byExercise].map(([id, modality], i) => ({
      ...pairOf("H-BENCH", "exercise", id, { exportAs: true }),
      hevyTemplateId: `H-SEND-${i}`,
      hevyType: SEND_TYPE[modality] ?? "weight_reps",
    })),
    sectionRules: [],
  };
}
