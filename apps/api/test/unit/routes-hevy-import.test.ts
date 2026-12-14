import { describe, expect, it } from "vitest";
import type { HevyImportBatch, HevyImportWorkout } from "@sin/core";
import type { HevyImportBatchRecord, HevyImportTally } from "../../src/repositories/hevy-import.js";
import { CORS_METHODS } from "../../src/plugins/cors-methods.js";
import { limitsWith } from "../helpers/build-test-app.js";
import { FakeHevyImportRepository } from "../helpers/fakes.js";
import { AS_A, AS_B, buildHevyApp, USER_A } from "../helpers/hevy-users.js";
import { capturingLogger } from "../helpers/capturing-logger.js";

const BATCH_URL = "/v1/hevy/import/workouts";
const FINISH_URL = "/v1/hevy/import/finish";

const workout = (over: Partial<HevyImportWorkout> = {}): HevyImportWorkout => ({
  hevyWorkoutId: "b459cba5-cd6d-463c-abd6-54f8eafcadcb",
  title: "Push day",
  description: null,
  startTime: "2026-09-10T10:00:00Z",
  endTime: "2026-09-10T11:00:00Z",
  tzOffsetMinutes: 0,
  exercises: [
    {
      exerciseTemplateId: "D04AC939",
      notes: null,
      supersetId: null,
      sets: [{ type: "normal", weightKg: 60, reps: 5, distanceMeters: null, durationSeconds: null, rpe: null, customMetric: null }],
    },
  ],
  ...over,
});
const batch = (workouts: HevyImportWorkout[] = [workout()], dryRun = false) => ({ dryRun, workouts });

async function setup(opts: Parameters<typeof buildHevyApp>[0] = {}) {
  const imports = new FakeHevyImportRepository();
  const { logger, lines, raw } = capturingLogger({ level: "info" });
  const { app } = await buildHevyApp({ hevyImportRepository: imports, logger, ...opts });
  return { app, imports, lines, raw };
}

describe("19.1 AC15 — gate, group, publication, limits, validation", () => {
  it.each([BATCH_URL, FINISH_URL])("POST %s for a user not on the list is 404, even with a malformed body", async (url) => {
    const { app, imports } = await setup();
    expect((await app.inject({ method: "POST", url, headers: AS_B, payload: batch() })).statusCode).toBe(404);
    const bad = await app.inject({ method: "POST", url, headers: { ...AS_B, "content-type": "application/json" }, payload: "{" });
    expect(bad.statusCode).toBe(404);
    expect(imports.batches).toEqual([]);
    expect(imports.finishes).toEqual([]);
  });

  it("an allowed user's batch reaches the repository and answers its results", async () => {
    const { app, imports } = await setup();
    const res = await app.inject({ method: "POST", url: BATCH_URL, headers: AS_A, payload: batch([workout()], true) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      dryRun: true,
      results: [
        {
          hevyWorkoutId: "b459cba5-cd6d-463c-abd6-54f8eafcadcb",
          outcome: "create",
          workoutId: null,
          matchedWorkoutId: null,
          unpaired: [],
          drops: [],
          notices: [],
          exerciseCount: 1,
          setCount: 1,
        },
      ],
    });
    expect(imports.batches.map((b) => b.userId)).toEqual([USER_A]);
  });

  it("finish takes no body and answers the repository's result", async () => {
    const { app, imports } = await setup();
    const res = await app.inject({ method: "POST", url: FINISH_URL, headers: AS_A });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ recomputed: true, rootCount: 3 });
    expect(imports.finishes).toEqual([USER_A]);
  });

  it.each([
    ["no workouts", batch([])],
    ["26 workouts", batch(Array.from({ length: 26 }, (_, i) => workout({ hevyWorkoutId: `h-${i}` })))],
    ["an unknown key", { ...batch(), extra: true }],
    ["a bad value", batch([workout({ tzOffsetMinutes: 9999 })])],
    ["no dryRun", { workouts: [workout()] }],
  ])("%s is 422 and the repository sees nothing", async (_label, payload) => {
    const { app, imports } = await setup();
    const res = await app.inject({ method: "POST", url: BATCH_URL, headers: AS_A, payload });
    expect(res.statusCode).toBe(422);
    expect(imports.batches).toEqual([]);
  });

  it("a body over 512 KiB is 413", async () => {
    const { app, imports } = await setup();
    const res = await app.inject({
      method: "POST",
      url: BATCH_URL,
      headers: { ...AS_A, "content-type": "application/json" },
      payload: JSON.stringify(batch([workout({ description: "x".repeat(513 * 1024) })])),
    });
    expect(res.statusCode).toBe(413);
    expect(imports.batches).toEqual([]);
  });

  it("both routes count against the hevy write group", async () => {
    const { app } = await setup({ rateLimits: limitsWith({ groups: { hevy: 1 } }) });
    expect((await app.inject({ method: "POST", url: BATCH_URL, headers: AS_A, payload: batch() })).statusCode).toBe(200);
    const second = await app.inject({ method: "POST", url: FINISH_URL, headers: AS_A });
    expect(second.statusCode).toBe(429);
    expect(second.headers["retry-after"]).toBeDefined();
  });

  it("neither route is in the published API document, and POST is a CORS method", async () => {
    const { app } = await setup();
    await app.ready();
    const paths = Object.keys((app.swagger() as { paths?: Record<string, unknown> }).paths ?? {});
    expect(paths.filter((p) => p.includes("import"))).toEqual([]);
    expect(CORS_METHODS).toContain("POST");
  });
});

describe("19.1 AC32 — logs", () => {
  it("a batch logs one hevy_import_batch line with counts only", async () => {
    const { app, lines } = await setup();
    await app.inject({ method: "POST", url: BATCH_URL, headers: AS_A, payload: batch([workout(), workout({ hevyWorkoutId: "h-2" })], true) });
    const logged = lines.filter((l) => l.msg === "hevy_import_batch");
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({
      level: 30,
      user_id: USER_A,
      dry_run: true,
      workouts: 2,
      outcomes: { create: 2 },
      sets_created: 2,
      sets_dropped: 0,
      ms: expect.any(Number),
    });
  });

  it("a successful batch logs partial: false", async () => {
    const { app, lines } = await setup();
    await app.inject({ method: "POST", url: BATCH_URL, headers: AS_A, payload: batch() });
    expect(lines.find((l) => l.msg === "hevy_import_batch")).toMatchObject({ partial: false, workouts: 1 });
  });

  it("Minor 158 — a 500 mid-batch still logs what was written", async () => {
    class FailingThird extends FakeHevyImportRepository {
      override async importBatch(userId: string, b: HevyImportBatch, now: Date, tally?: HevyImportTally): Promise<HevyImportBatchRecord> {
        for (let i = 0; i < 2; i++) {
          tally!.results += 1;
          tally!.setsCreated += 2;
          tally!.setsDropped += 1;
          tally!.outcomes.create = (tally!.outcomes.create ?? 0) + 1;
        }
        throw new Error("injected: workout 3 failed");
      }
    }
    const { app, lines } = await setup({ hevyImportRepository: new FailingThird() });
    const res = await app.inject({ method: "POST", url: BATCH_URL, headers: AS_A, payload: batch([workout(), workout(), workout()]) });
    expect(res.statusCode).toBe(500);
    const logged = lines.filter((l) => l.msg === "hevy_import_batch");
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({
      user_id: USER_A,
      dry_run: false,
      workouts: 2,
      outcomes: { create: 2 },
      sets_created: 4,
      sets_dropped: 2,
      partial: true,
    });
  });

  it("a finish logs hevy_import_finished", async () => {
    const { app, lines } = await setup();
    await app.inject({ method: "POST", url: FINISH_URL, headers: AS_A });
    expect(lines.filter((l) => l.msg === "hevy_import_finished")).toEqual([
      expect.objectContaining({ level: 30, user_id: USER_A, recomputed: true, root_count: 3, ms: expect.any(Number) }),
    ]);
  });
});

describe("19.1 AC35 — static messages and redaction", () => {
  it("no log line or 422 body carries a Hevy title, note or id", async () => {
    const { app, raw } = await setup();
    const secret = workout({
      hevyWorkoutId: "SECRET-ID",
      title: "SECRET-TITLE",
      description: "SECRET-NOTE",
      exercises: [{ exerciseTemplateId: "SECRET-ID", notes: "SECRET-NOTE", supersetId: null, sets: [] }],
    });
    const ok = await app.inject({ method: "POST", url: BATCH_URL, headers: AS_A, payload: batch([secret]) });
    expect(ok.statusCode).toBe(200);
    const bad = await app.inject({ method: "POST", url: BATCH_URL, headers: AS_A, payload: batch([{ ...secret, tzOffsetMinutes: 9999 }]) });
    expect(bad.statusCode).toBe(422);
    const text = raw.join("\n") + bad.body;
    for (const s of ["SECRET-ID", "SECRET-TITLE", "SECRET-NOTE"]) expect(text).not.toContain(s);
  });
});

describe("refactor 2 PR 1 §3.6 — a database-rejected import row is counted by its code", () => {
  /** Answers the second workout `rejected` by a 23514, as the real run does: the code goes to the tally only. */
  class SecondRejected extends FakeHevyImportRepository {
    override async importBatch(userId: string, b: HevyImportBatch, now?: Date, tally?: HevyImportTally): Promise<HevyImportBatchRecord> {
      const out = await super.importBatch(userId, b, now, tally);
      const second = out.results[1]!;
      out.results[1] = { ...second, outcome: "rejected", exerciseCount: 0, setCount: 0 };
      tally!.outcomes.create = (tally!.outcomes.create ?? 0) - 1;
      tally!.outcomes.rejected = 1;
      tally!.setsCreated -= second.setCount;
      tally!.rejectedSqlstates["23514"] = (tally!.rejectedSqlstates["23514"] ?? 0) + 1;
      return { ...out, setsCreated: out.setsCreated - second.setCount };
    }
  }

  const twoWorkouts = () => batch([workout(), workout({ hevyWorkoutId: "h-2" })]);

  it("the response holds no code: byte-identical to a rejected result's", async () => {
    const { app } = await setup({ hevyImportRepository: new SecondRejected() });
    const res = await app.inject({ method: "POST", url: BATCH_URL, headers: AS_A, payload: twoWorkouts() });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe(
      '{"dryRun":false,"results":[' +
        '{"hevyWorkoutId":"b459cba5-cd6d-463c-abd6-54f8eafcadcb","outcome":"create","workoutId":null,"matchedWorkoutId":null,"unpaired":[],"drops":[],"notices":[],"exerciseCount":1,"setCount":1},' +
        '{"hevyWorkoutId":"h-2","outcome":"rejected","workoutId":null,"matchedWorkoutId":null,"unpaired":[],"drops":[],"notices":[],"exerciseCount":0,"setCount":0}' +
        "]}",
    );
  });

  it("hevy_import_batch carries rejected_sqlstates", async () => {
    const { app, lines } = await setup({ hevyImportRepository: new SecondRejected() });
    await app.inject({ method: "POST", url: BATCH_URL, headers: AS_A, payload: twoWorkouts() });
    expect(lines.find((l) => l.msg === "hevy_import_batch")).toMatchObject({ rejected_sqlstates: { "23514": 1 }, outcomes: { create: 1, rejected: 1 } });
  });

  it("a batch with no database rejection logs rejected_sqlstates: {}", async () => {
    const { app, lines } = await setup();
    await app.inject({ method: "POST", url: BATCH_URL, headers: AS_A, payload: batch() });
    expect(lines.find((l) => l.msg === "hevy_import_batch")).toMatchObject({ rejected_sqlstates: {} });
  });
});
