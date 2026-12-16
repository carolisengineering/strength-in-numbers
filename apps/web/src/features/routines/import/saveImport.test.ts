import { normalizeExerciseName, readWorkoutText, type CreateExercise, type Exercise } from "@sin/core";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "../../../api";
import { exerciseId, makeExercise } from "../../../test/catalogFixtures";
import { USER_ID } from "../../../test/catalogHarness";
import { HIRAYA_TEXT, importCatalog } from "../../../test/importFixtures";
import { CreatedExerciseLedger } from "../../catalog/createdExerciseLedger";
import { CatalogRefreshError } from "../../catalog/refreshCatalogOrThrow";
import { EXERCISE_LIMIT_MESSAGE } from "../../catalog/fieldErrors";
import { lookupIn } from "../exerciseLookup";
import { LIMIT_MESSAGE, OFFLINE_SAVE, RATE_LIMITED, SAVE_FAILED } from "../messages";
import { actions, initialDraft, reduce, type Draft } from "../routineDraft";
import { toRoutineInput } from "../validateDraft";
import { cardNames, initialCards } from "./cards";
import { buildHandoff, indexRowsById, type PendingExercise } from "./handoff";
import { draftFromImport } from "./importDraft";
import { createFailed } from "./messages";
import { prepareImportBody, referencedPending, withExerciseIds, type SaveImportDeps } from "./saveImport";
import { observability } from "../../../test/observabilityStub";

const read = readWorkoutText(HIRAYA_TEXT);
const placeholders = new Map<string, string>();
const placeholderFor = (k: string) => placeholders.get(k) ?? (placeholders.set(k, crypto.randomUUID()), placeholders.get(k)!);
const handoff = buildHandoff({ read, cards: initialCards(cardNames(read), importCatalog), rowById: indexRowsById(importCatalog), placeholderFor });
const pending = handoff.pending;
const pendingInfo = new Map([...pending].map(([id, p]) => [id, { name: p.input.name, modality: p.input.modality }]));
const lookup = lookupIn(importCatalog, { synced: true, pending: pendingInfo });
const draft = draftFromImport(handoff.plan, (k) => handoff.exerciseIdOf.get(k)!);
const bodyOf = (d: Draft) => toRoutineInput(d, { modalityOf: (id) => lookup(id).modality });
const body = bodyOf(draft);
const newLedger = () => new CreatedExerciseLedger();
const phOf = (name: string) => placeholderFor(normalizeExerciseName(name));
const without = (d: Draft, name: string) => d.items.filter((i) => i.exerciseId === phOf(name)).reduce((acc, i) => reduce(acc, actions.remove(i.key)), d);

let minted = 100;
function fakeDeps(options: { hold?: boolean; failOn?: string; error?: ApiError | Error; loseOn?: string } = {}) {
  const calls: string[] = [];
  const visible: Exercise[] = [...importCatalog];
  const held: Array<() => void> = [];
  let failOn = options.failOn;
  let loseOn = options.loseOn;
  // Minor 821: a refresh that rejects (the list couldn't be refreshed), and the device's online state.
  let refreshFails = false;
  let refreshError: unknown = null;
  let online = true;
  const createCustom = vi.fn(async (input: CreateExercise) => {
    calls.push(`create:${input.name}`);
    if (options.hold) await new Promise<void>((resolve) => held.push(resolve));
    if (input.name === failOn) throw options.error ?? new ApiError({ status: 500, type: "about:blank", title: "Server error", requestId: "req-fake" });
    const row = makeExercise({ id: exerciseId(minted++), name: input.name, modality: input.modality, ownerUserId: USER_ID, primaryMuscleId: null, equipmentId: null });
    visible.push(row);
    if (input.name === loseOn) {
      loseOn = undefined;
      throw ApiError.network("req-lost", new TypeError("Failed to fetch"));
    }
    return row;
  });
  const deps: SaveImportDeps = {
    createCustom,
    refresh: async (force: boolean) => {
      calls.push(`refresh:${force}`);
      if (refreshError !== null) throw refreshError;
      if (refreshFails) throw new Error("catalog refresh failed");
    },
    visibleRows: () => visible,
    isOnline: () => online,
  };
  return {
    deps,
    calls,
    createCustom,
    heal: () => (failOn = undefined),
    failRefresh: () => (refreshFails = true),
    failRefreshWith: (error: unknown) => (refreshError = error),
    goOffline: () => (online = false),
    releaseNext: () => held.shift()?.(),
  };
}

describe("10.4 AC31 — creates in order, one at a time, then real ids in the body", () => {
  it("first-appearance order; each create awaited before the next; no placeholder left", async () => {
    const f = fakeDeps({ hold: true });
    const p = prepareImportBody({ body, draft, pending, ledger: newLedger(), atLimit: false }, f.deps);
    await vi.waitFor(() => expect(f.calls).toEqual(["create:Hand Release Pushups"]));
    f.releaseNext();
    await vi.waitFor(() => expect(f.calls).toHaveLength(2));
    f.releaseNext();
    await vi.waitFor(() => expect(f.calls).toHaveLength(3));
    f.releaseNext();
    const r = await p;
    expect(f.calls).toEqual(["create:Hand Release Pushups", "create:Front Raise", "create:Reverse Fly"]);
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r.ok && r.body)).not.toMatch(new RegExp([...pending.keys()].join("|")));
  });
  it("referencedPending and withExerciseIds", () => {
    expect(referencedPending(draft, pending)).toEqual(["Hand Release Pushups", "Front Raise", "Reverse Fly"].map(phOf));
    const swapped = withExerciseIds(body, new Map([[phOf("Front Raise"), exerciseId(7)]]));
    expect(swapped.items.filter((i) => i.exerciseId === exerciseId(7))).toHaveLength(1);
    expect(body.items.some((i) => i.exerciseId === exerciseId(7))).toBe(false); // the input is not changed
  });
});

describe("10.4 AC33 — a pending exercise with no items left is not created", () => {
  it("removed items", async () => {
    const f = fakeDeps();
    const d = without(draft, "Reverse Fly");
    await prepareImportBody({ body: bodyOf(d), draft: d, pending, ledger: newLedger(), atLimit: false }, f.deps);
    expect(f.calls).toEqual(["create:Hand Release Pushups", "create:Front Raise"]);
  });
});

describe("10.4 AC32 — failure and retry never create twice", () => {
  it("a failed create stops; the next Save reuses earlier creates and refreshes first", async () => {
    const ledger = newLedger();
    const f = fakeDeps({ failOn: "Front Raise" });
    expect(await prepareImportBody({ body, draft, pending, ledger, atLimit: false }, f.deps)).toEqual({ ok: false, message: createFailed("Front Raise"), requestId: "req-fake" });
    expect(ledger.size).toBe(1);
    f.heal();
    expect((await prepareImportBody({ body, draft, pending, ledger, atLimit: false }, f.deps)).ok).toBe(true);
    expect(f.calls).toEqual(["create:Hand Release Pushups", "create:Front Raise", "refresh:true", "create:Front Raise", "create:Reverse Fly"]);
  });

  it("a lost response: the retry finds the exercise by name and does not create it", async () => {
    const ledger = newLedger();
    const f = fakeDeps({ loseOn: "Front Raise" });
    expect(await prepareImportBody({ body, draft, pending, ledger, atLimit: false }, f.deps)).toEqual({ ok: false, message: OFFLINE_SAVE, requestId: null });
    const r = await prepareImportBody({ body, draft, pending, ledger, atLimit: false }, f.deps);
    expect(r.ok).toBe(true);
    expect(f.calls).toEqual(["create:Hand Release Pushups", "create:Front Raise", "refresh:true", "create:Reverse Fly"]);
    const created = f.deps.visibleRows().find((e) => e.name === "Front Raise")!;
    expect(r.ok && r.body.items.some((i) => i.exerciseId === created.id)).toBe(true);
  });

  // minor 1303
  it("10.4 AC32 / #444 — a lost response for '???': the retry finds it by its exact name and creates it once", async () => {
    const [ph, entry] = [...pending][0]!;
    const onePending = new Map<string, PendingExercise>([[ph, { ...entry, input: { ...entry.input, name: "???" } }]]);
    const oneDraft = reduce(initialDraft(), actions.add(ph));
    const f = fakeDeps({ loseOn: "???" });
    const ledger = newLedger();
    const args = { body: bodyOf(oneDraft), draft: oneDraft, pending: onePending, ledger, atLimit: false };
    expect(await prepareImportBody(args, f.deps)).toEqual({ ok: false, message: OFFLINE_SAVE, requestId: null });
    const r = await prepareImportBody(args, f.deps);
    expect(r.ok).toBe(true);
    expect(f.calls).toEqual(["create:???", "refresh:true"]);
    const made = f.deps.visibleRows().filter((e) => e.name === "???");
    expect(made).toHaveLength(1);
    expect(r.ok && r.body.items[0]!.exerciseId).toBe(made[0]!.id);
  });

  it("minor 1095: '???' and '!!!' pending in one Save, the first create's response lost: the retry makes two exercises, each item on its own", async () => {
    const [[ph1, e1], [ph2, e2]] = [...pending] as [[string, PendingExercise], [string, PendingExercise]];
    const twoPending = new Map<string, PendingExercise>([
      [ph1, { ...e1, input: { ...e1.input, name: "???" } }],
      [ph2, { ...e2, input: { ...e2.input, name: "!!!" } }],
    ]);
    const twoDraft = reduce(reduce(initialDraft(), actions.add(ph1)), actions.add(ph2));
    const f = fakeDeps({ loseOn: "???" });
    const args = { body: bodyOf(twoDraft), draft: twoDraft, pending: twoPending, ledger: newLedger(), atLimit: false };
    expect(await prepareImportBody(args, f.deps)).toEqual({ ok: false, message: OFFLINE_SAVE, requestId: null });
    const r = await prepareImportBody(args, f.deps);
    expect(r.ok).toBe(true);
    expect(f.calls).toEqual(["create:???", "refresh:true", "create:!!!"]);
    const questions = f.deps.visibleRows().filter((e) => e.name === "???");
    const bangs = f.deps.visibleRows().filter((e) => e.name === "!!!");
    expect(questions).toHaveLength(1);
    expect(bangs).toHaveLength(1);
    expect(r.ok && r.body.items.map((i) => i.exerciseId)).toEqual([questions[0]!.id, bangs[0]!.id]);
  });

  // minor 1303
  it("10.4 AC32 / #444 code review — an older '???' is never adopted: after a failed create, the retry creates it", async () => {
    const [ph, entry] = [...pending][0]!;
    const onePending = new Map<string, PendingExercise>([[ph, { ...entry, input: { ...entry.input, name: "???" } }]]);
    const oneDraft = reduce(initialDraft(), actions.add(ph));
    const f = fakeDeps({ failOn: "???" });
    (f.deps.visibleRows() as Exercise[]).push(makeExercise({ id: exerciseId(900), name: "???", ownerUserId: USER_ID }));
    const ledger = newLedger();
    const args = { body: bodyOf(oneDraft), draft: oneDraft, pending: onePending, ledger, atLimit: false };
    expect((await prepareImportBody(args, f.deps)).ok).toBe(false);
    f.heal();
    const r = await prepareImportBody(args, f.deps);
    expect(f.calls).toEqual(["create:???", "refresh:true", "create:???"]);
    expect(r.ok && r.body.items[0]!.exerciseId).not.toBe(exerciseId(900));
  });

  it("a retry never matches a new exercise to another by an empty name key", async () => {
    // "!!!" and "???" are valid names with no letter or digit: both normalize to "".
    const [ph, entry] = [...pending][0]!;
    const onePending = new Map<string, PendingExercise>([[ph, { ...entry, input: { ...entry.input, name: "???" } }]]);
    const oneDraft = reduce(initialDraft(), actions.add(ph));
    const f = fakeDeps();
    (f.deps.visibleRows() as Exercise[]).push(makeExercise({ id: exerciseId(900), name: "!!!", ownerUserId: USER_ID }));
    const ledger = newLedger();
    ledger.startAttempt([]);
    const r = await prepareImportBody({ body: bodyOf(oneDraft), draft: oneDraft, pending: onePending, ledger, atLimit: false }, f.deps);
    expect(f.calls).toContain("create:???");
    expect(r.ok).toBe(true);
    expect(r.ok && r.body.items[0]!.exerciseId).not.toBe(exerciseId(900));
  });

  it.each([
    [409, "exercise-limit-reached", EXERCISE_LIMIT_MESSAGE, null],
    [429, "rate-limited", RATE_LIMITED, null],
    [422, "validation-error", createFailed("Hand Release Pushups"), "req-x"],
  ] as const)("%i %s → its message", async (status, type, message, requestId) => {
    const f = fakeDeps({ failOn: "Hand Release Pushups", error: new ApiError({ status, type, title: "t", requestId: "req-x" }) });
    expect(await prepareImportBody({ body, draft, pending, ledger: newLedger(), atLimit: false }, f.deps)).toEqual({ ok: false, message, requestId });
    expect(f.calls).toEqual(["create:Hand Release Pushups"]);
    // Refactor 2 PR 3a, minor 1333: each of these has its sentence, so none is reported.
    expect(observability.reportError).not.toHaveBeenCalled();
  });

  it.each([
    ["a 500", new ApiError({ status: 500, type: "about:blank", title: "t", requestId: "req-x" })],
    ["a 404", new ApiError({ status: 404, type: "not-found", title: "t", requestId: "req-x" })],
    ["the network", ApiError.network("req-x", new Error("down"))],
    ["a 401", new ApiError({ status: 401, type: "about:blank", title: "t", requestId: "req-x" })],
  ] as const)("refactor 2 PR 3a, minor 1333: %s is expected: its sentence, no report", async (_label, error) => {
    const f = fakeDeps({ failOn: "Hand Release Pushups", error });
    expect((await prepareImportBody({ body, draft, pending, ledger: newLedger(), atLimit: false }, f.deps)).ok).toBe(false);
    expect(observability.reportError).not.toHaveBeenCalled();
  });

  it("refactor 2 PR 3a, minor 1333: an unexpected 4xx (a 403 with no known slug) is reported", async () => {
    const error = new ApiError({ status: 403, type: "forbidden", title: "t", requestId: "req-x" });
    const f = fakeDeps({ failOn: "Hand Release Pushups", error });
    expect((await prepareImportBody({ body, draft, pending, ledger: newLedger(), atLimit: false }, f.deps)).ok).toBe(false);
    expect(observability.reportError.mock.calls).toEqual([[error, { source: "routine-import", op: "create-exercise-import" }]]);
  });

  it("refactor 2 PR 3a, minor 1333: a reply the app can't read is shown with its request id and reported, with static tags only", async () => {
    const error = ApiError.malformed(201, "req-x", "The server's response did not match the expected shape.", new Error("Hand Release Pushups"));
    const f = fakeDeps({ failOn: "Hand Release Pushups", error });
    expect(await prepareImportBody({ body, draft, pending, ledger: newLedger(), atLimit: false }, f.deps)).toEqual({
      ok: false,
      message: createFailed("Hand Release Pushups"),
      requestId: "req-x",
    });
    expect(observability.reportError.mock.calls).toEqual([[error, { source: "routine-import", op: "create-exercise-import" }]]);
  });

  it("a non-ApiError is reported with static tags only", async () => {
    const f = fakeDeps({ failOn: "Hand Release Pushups", error: new Error("boom Hand Release Pushups") });
    expect(await prepareImportBody({ body, draft, pending, ledger: newLedger(), atLimit: false }, f.deps)).toEqual({ ok: false, message: createFailed("Hand Release Pushups"), requestId: null });
    expect(observability.reportError).toHaveBeenCalledTimes(1);
    expect(observability.reportError.mock.calls[0]![1]).toEqual({ source: "routine-import", op: "create-exercise" });
  });

  it("a renamed New card is created afresh (Review Focus 4)", async () => {
    const ledger = newLedger();
    ledger.startAttempt([]);
    ledger.record(phOf("Front Raise"), exerciseId(55), "frontraise");
    const renamed = new Map<string, PendingExercise>(pending);
    const old = renamed.get(phOf("Front Raise"))!;
    renamed.set(phOf("Front Raise"), { ...old, input: { ...old.input, name: "Front Raises Cable" } });
    const f = fakeDeps();
    await prepareImportBody({ body, draft, pending: renamed, ledger, atLimit: false }, f.deps);
    expect(f.calls).toContain("create:Front Raises Cable");
  });

  it("removing the failing exercise's items, the next Save creates only what remains (Review Focus 3)", async () => {
    const ledger = newLedger();
    const f = fakeDeps({ failOn: "Front Raise" });
    await prepareImportBody({ body, draft, pending, ledger, atLimit: false }, f.deps);
    const d = without(draft, "Front Raise");
    expect((await prepareImportBody({ body: bodyOf(d), draft: d, pending, ledger, atLimit: false }, f.deps)).ok).toBe(true);
    expect(f.calls).toEqual(["create:Hand Release Pushups", "create:Front Raise", "refresh:true", "create:Reverse Fly"]);
  });

  it("a Save cancelled mid-sequence creates nothing more", async () => {
    const f = fakeDeps({ hold: true });
    const controller = new AbortController();
    const p = prepareImportBody({ body, draft, pending, ledger: newLedger(), atLimit: false, signal: controller.signal }, f.deps);
    await vi.waitFor(() => expect(f.calls).toEqual(["create:Hand Release Pushups"]));
    controller.abort();
    f.releaseNext();
    expect((await p).ok).toBe(false);
    expect(f.calls).toEqual(["create:Hand Release Pushups"]);
  });

  it("a recorded exercise that has left the list since is created afresh on the retry", async () => {
    const ledger = newLedger();
    ledger.startAttempt([]);
    ledger.record(phOf("Hand Release Pushups"), exerciseId(77), normalizeExerciseName("Hand Release Pushups"));
    const f = fakeDeps();
    const r = await prepareImportBody({ body, draft, pending, ledger, atLimit: false }, f.deps);
    expect(f.calls[1]).toBe("create:Hand Release Pushups");
    expect(r.ok && r.body.items.some((i) => i.exerciseId === exerciseId(77))).toBe(false);
  });

  it("at the routine limit nothing is created", async () => {
    const f = fakeDeps();
    expect(await prepareImportBody({ body, draft, pending, ledger: newLedger(), atLimit: true }, f.deps)).toEqual({ ok: false, message: LIMIT_MESSAGE, requestId: null });
    expect(f.calls).toEqual([]);
  });
});

describe("minor 821 — a retry whose list refresh fails stops (#418)", () => {
  it("minor 821: the second Save creates nothing and says the routine wasn't saved", async () => {
    const f = fakeDeps({ failOn: "Front Raise" });
    const args = { body, draft, pending, ledger: newLedger(), atLimit: false };
    expect((await prepareImportBody(args, f.deps)).ok).toBe(false);
    f.heal();
    f.failRefresh();
    expect(await prepareImportBody(args, f.deps)).toEqual({ ok: false, message: SAVE_FAILED, requestId: null });
    expect(f.calls.at(-1)).toBe("refresh:true");
  });

  it("minor 821: offline, it says the offline line", async () => {
    const f = fakeDeps({ failOn: "Front Raise" });
    const args = { body, draft, pending, ledger: newLedger(), atLimit: false };
    expect((await prepareImportBody(args, f.deps)).ok).toBe(false);
    f.heal();
    f.failRefresh();
    f.goOffline();
    expect(await prepareImportBody(args, f.deps)).toEqual({ ok: false, message: OFFLINE_SAVE, requestId: null });
    expect(f.calls.at(-1)).toBe("refresh:true");
  });

  it("Review Focus 3: a first Save never refreshes, so a broken refresh doesn't stop it", async () => {
    const f = fakeDeps();
    f.failRefresh();
    const result = await prepareImportBody({ body, draft, pending, ledger: newLedger(), atLimit: false }, f.deps);
    expect(result.ok).toBe(true);
    expect(f.calls.some((call) => call.startsWith("refresh"))).toBe(false);
  });
});

describe("minors 1190, 1193 — a retry's failed refresh says why", () => {
  it("minor 1190: a network refresh failure while the device says online is the offline line, with no id", async () => {
    const f = fakeDeps({ failOn: "Front Raise" });
    const args = { body, draft, pending, ledger: newLedger(), atLimit: false };
    expect((await prepareImportBody(args, f.deps)).ok).toBe(false);
    f.heal();
    f.failRefreshWith(new CatalogRefreshError({ network: true, requestId: "req-n" }));
    expect(await prepareImportBody(args, f.deps)).toEqual({ ok: false, message: OFFLINE_SAVE, requestId: null });
  });

  it("minor 1193: a server refresh failure says the save failed and shows the refresh's request id", async () => {
    const f = fakeDeps({ failOn: "Front Raise" });
    const args = { body, draft, pending, ledger: newLedger(), atLimit: false };
    expect((await prepareImportBody(args, f.deps)).ok).toBe(false);
    f.heal();
    f.failRefreshWith(new CatalogRefreshError({ network: false, requestId: "req-1" }));
    expect(await prepareImportBody(args, f.deps)).toEqual({ ok: false, message: SAVE_FAILED, requestId: "req-1" });
  });
});
