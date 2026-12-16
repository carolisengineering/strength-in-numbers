import type { CreateExercise, Exercise, HevyMapping, HevyTemplate } from "@sin/core";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "../../../api";
import { observability } from "../../../test/observabilityStub";
import { exerciseId, makeExercise } from "../../../test/catalogFixtures";
import { CreatedExerciseLedger } from "../../catalog/createdExerciseLedger";
import { CatalogRefreshError } from "../../catalog/refreshCatalogOrThrow";
import { EXERCISE_LIMIT_MESSAGE } from "../../catalog/fieldErrors";
import type { PairInput } from "../mapping/useMappingMutations";
import { describeError } from "../../../observability/describeError";
import { HEVY_COPY, MAPPING_OFFLINE, MAPPING_SAVE_FAILED, createFailed, mappingRateLimited } from "../messages";
import type { PairingDecision } from "./pairingCards";
import { CREATE_GAP_MS, PAIR_BATCH_MAX, savePairings, type SavePairingsDeps } from "./savePairings";

const tpl = (id: string, title = `Hevy ${id}`, type = "weight_reps") => ({ id, title, type, is_custom: true }) as HevyTemplate;
const create = (id: string, name = `New ${id}`): PairingDecision => ({ template: tpl(id), action: "create", create: { name, modality: "weight_reps" } as CreateExercise, rule: null });
const problem = (status: number, type: string, extra: Partial<ConstructorParameters<typeof ApiError>[0]> = {}) =>
  new ApiError({ status, type, title: type, requestId: "r", ...extra });

/** A fake clock and API: creates mint ids, the patch echoes what it was sent. */
function fakes(opts: { onCreate?: (input: CreateExercise, n: number) => void; visible?: () => Exercise[] } = {}) {
  let now = 1_000_000;
  let n = 0;
  const createdAt: number[] = [];
  const patches: PairInput[][] = [];
  const deps: SavePairingsDeps = {
    createCustom: vi.fn(async (input: CreateExercise) => {
      n += 1;
      opts.onCreate?.(input, n);
      createdAt.push(now);
      return makeExercise({ id: exerciseId(500 + n), name: input.name });
    }),
    refresh: vi.fn(async () => {}),
    visibleRows: () => opts.visible?.() ?? [],
    patchMapping: vi.fn(async (body: { upsert: PairInput[] }) => {
      patches.push(body.upsert);
      return { pairs: body.upsert.map((p) => ({ ...p, exerciseActive: p.exerciseId === null ? null : true })), sectionRules: [] } as HevyMapping;
    }),
    sleep: vi.fn(async (ms: number) => {
      now += ms;
    }),
    now: () => now,
    isOnline: () => true,
  };
  return { deps, createdAt, patches };
}

describe("20.0 AC28, AC29 — savePairings writes only when called, and leaves nothing half-done", () => {
  it("creates one at a time, in order, at least 4 s apart, reporting progress", async () => {
    const { deps, createdAt } = fakes();
    const progress: string[] = [];
    const out = await savePairings(
      { decisions: [create("A"), create("B"), create("C")], ledger: new CreatedExerciseLedger(), onProgress: ({ created, total }) => void progress.push(`${created}/${total}`) },
      deps,
    );
    expect(out.ok).toBe(true);
    expect(progress).toEqual(["1/3", "2/3", "3/3"]);
    expect(createdAt[1]! - createdAt[0]!).toBeGreaterThanOrEqual(CREATE_GAP_MS);
    expect(createdAt[2]! - createdAt[1]!).toBeGreaterThanOrEqual(CREATE_GAP_MS);
  });

  it("16 creates take at least a minute (under 15 a minute)", async () => {
    const { deps, createdAt } = fakes();
    await savePairings({ decisions: Array.from({ length: 16 }, (_, i) => create(`T${i}`)), ledger: new CreatedExerciseLedger() }, deps);
    expect(createdAt.at(-1)! - createdAt[0]!).toBeGreaterThanOrEqual(60_000);
  });

  it("a 429 waits its Retry-After and retries once; a second 429 stops before any pair is written", async () => {
    let calls = 0;
    const { deps } = fakes({
      onCreate: () => {
        calls += 1;
        if (calls === 1) throw problem(429, "rate-limited", { retryAfterMs: 9000 });
      },
    });
    expect((await savePairings({ decisions: [create("A")], ledger: new CreatedExerciseLedger() }, deps)).ok).toBe(true);
    expect(deps.sleep).toHaveBeenCalledWith(9000, undefined);

    const again = fakes({ onCreate: () => void (() => { throw problem(429, "rate-limited", { retryAfterMs: 1000 }); })() });
    const out = await savePairings({ decisions: [create("A")], ledger: new CreatedExerciseLedger() }, again.deps);
    expect(out).toEqual({ ok: false, message: mappingRateLimited(1000), stage: "create" });
    expect(again.deps.patchMapping).not.toHaveBeenCalled();
  });

  it("the exercise cap stops with its sentence and writes no pair", async () => {
    const { deps } = fakes({ onCreate: () => void (() => { throw problem(409, "exercise-limit-reached"); })() });
    const out = await savePairings({ decisions: [create("A")], ledger: new CreatedExerciseLedger() }, deps);
    expect(out).toEqual({ ok: false, message: EXERCISE_LIMIT_MESSAGE, stage: "create" });
    expect(deps.patchMapping).not.toHaveBeenCalled();
  });

  it("a retry after a lost response refreshes, reuses what exists, and creates each name once (Review Focus 3)", async () => {
    const made: Exercise[] = [];
    let lose = true;
    const { deps } = fakes({
      onCreate: (input, n) => {
        made.push(makeExercise({ id: exerciseId(500 + n), name: input.name }));
        if (n === 2 && lose) {
          lose = false;
          throw new ApiError({ status: 0, type: "network", title: "network", requestId: "r", isNetworkError: true });
        }
      },
      visible: () => made,
    });
    const ledger = new CreatedExerciseLedger();
    const decisions = [create("A", "Alpha"), create("B", "Bravo")];
    expect((await savePairings({ decisions, ledger }, deps)).ok).toBe(false);
    const out = await savePairings({ decisions, ledger }, deps);
    expect(out.ok).toBe(true);
    expect(deps.refresh).toHaveBeenCalledWith(true);
    expect((deps.createCustom as ReturnType<typeof vi.fn>).mock.calls.map(([i]) => (i as CreateExercise).name)).toEqual(["Alpha", "Bravo"]);
  });

  // minor 1303
  it("20.0 AC29 / #444 — a lost response for '???': the retry reuses it and creates '???' once", async () => {
    const made: Exercise[] = [];
    let lose = true;
    const { deps } = fakes({
      onCreate: (input, n) => {
        made.push(makeExercise({ id: exerciseId(500 + n), name: input.name }));
        if (lose) {
          lose = false;
          throw new ApiError({ status: 0, type: "network", title: "network", requestId: "r", isNetworkError: true });
        }
      },
      visible: () => made,
    });
    const ledger = new CreatedExerciseLedger();
    const decisions = [create("A", "???")];
    expect((await savePairings({ decisions, ledger }, deps)).ok).toBe(false);
    expect((await savePairings({ decisions, ledger }, deps)).ok).toBe(true);
    expect((deps.createCustom as ReturnType<typeof vi.fn>).mock.calls.map(([i]) => (i as CreateExercise).name)).toEqual(["???"]);
  });

  it("minor 1095: '???' and '!!!' cards in one Save, the first create's response lost: the retry creates '!!!' once and pairs each card with its own", async () => {
    const made: Exercise[] = [];
    let lose = true;
    const { deps, patches } = fakes({
      onCreate: (input, n) => {
        made.push(makeExercise({ id: exerciseId(500 + n), name: input.name }));
        if (lose) {
          lose = false;
          throw new ApiError({ status: 0, type: "network", title: "network", requestId: "r", isNetworkError: true });
        }
      },
      visible: () => made,
    });
    const ledger = new CreatedExerciseLedger();
    const decisions = [create("A", "???"), create("B", "!!!")];
    expect((await savePairings({ decisions, ledger }, deps)).ok).toBe(false);
    expect((await savePairings({ decisions, ledger }, deps)).ok).toBe(true);
    expect((deps.createCustom as ReturnType<typeof vi.fn>).mock.calls.map(([i]) => (i as CreateExercise).name)).toEqual(["???", "!!!"]);
    const idOf = (name: string) => made.find((e) => e.name === name)!.id;
    const last = patches.at(-1)!;
    expect(last.find((p) => p.hevyTemplateId === "A")!.exerciseId).toBe(idOf("???"));
    expect(last.find((p) => p.hevyTemplateId === "B")!.exerciseId).toBe(idOf("!!!"));
  });

  // minor 1303
  it("20.0 AC29 / #444 code review — two New '???' cards, the second's create fails: the retry creates it, not sharing the first's", async () => {
    const made: Exercise[] = [];
    let fail = true;
    const { deps, patches } = fakes({
      onCreate: (input, n) => {
        if (n === 2 && fail) {
          fail = false;
          throw problem(500, "internal");
        }
        made.push(makeExercise({ id: exerciseId(500 + n), name: input.name }));
      },
      visible: () => made,
    });
    const ledger = new CreatedExerciseLedger();
    const decisions = [create("A", "???"), create("B", "???")];
    expect((await savePairings({ decisions, ledger }, deps)).ok).toBe(false);
    expect((await savePairings({ decisions, ledger }, deps)).ok).toBe(true);
    expect((deps.createCustom as ReturnType<typeof vi.fn>).mock.calls.map(([i]) => (i as CreateExercise).name)).toEqual(["???", "???", "???"]);
    expect(new Set(patches.flat().map((pair) => pair.exerciseId)).size).toBe(2);
  });

  it("pairs go in batches of 200, in order: created and paired exercises, skips, exportAs false, title and type from the template", async () => {
    const { deps, patches } = fakes();
    const pairs: PairingDecision[] = Array.from({ length: 250 }, (_, i) => ({ template: tpl(`P${i}`), action: "pair", exerciseId: exerciseId(1), rule: null }));
    const decisions: PairingDecision[] = [create("C"), ...pairs, { template: tpl("S", "Stretching", "duration"), action: "skip" }];
    const out = await savePairings({ decisions, ledger: new CreatedExerciseLedger() }, deps);
    expect(out.ok).toBe(true);
    expect(PAIR_BATCH_MAX).toBe(200);
    expect(patches.map((b) => b.length)).toEqual([200, 52]);
    const all = patches.flat();
    expect(all[0]).toEqual({ hevyTemplateId: "C", hevyTitle: "Hevy C", hevyType: "weight_reps", role: "exercise", exerciseId: exerciseId(501), measureRule: null, exportAs: false });
    expect(all.at(-1)).toEqual({ hevyTemplateId: "S", hevyTitle: "Stretching", hevyType: "duration", role: "skip", exerciseId: null, measureRule: null, exportAs: false });
    expect(all.every((p) => p.exportAs === false)).toBe(true);
  });

  it("an abort between creates stops: no further create, no pairs", async () => {
    const controller = new AbortController();
    const { deps } = fakes({ onCreate: (_i, n) => void (n === 1 ? controller.abort() : undefined) });
    const out = await savePairings({ decisions: [create("A"), create("B")], ledger: new CreatedExerciseLedger(), signal: controller.signal }, deps);
    expect(out.ok).toBe(false);
    expect(deps.createCustom).toHaveBeenCalledTimes(1);
    expect(deps.patchMapping).not.toHaveBeenCalled();
  });
});

describe("20.0 AC28 — a cancel during a wait is a stop, not a failure (code review)", () => {
  /** The real shared sleep rejects with an AbortError when its signal aborts. */
  const abortingSleep = (controller: AbortController) =>
    vi.fn(async () => {
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    });

  it("during the gap between creates", async () => {
    const controller = new AbortController();
    const { deps, patches } = fakes();
    deps.sleep = abortingSleep(controller);
    const out = await savePairings({ decisions: [create("A"), create("B")], ledger: new CreatedExerciseLedger(), signal: controller.signal }, deps);
    expect(out).toEqual({ ok: false, message: HEVY_COPY.aborted, stage: "create" });
    expect(patches).toEqual([]);
  });

  it("during a 429's Retry-After wait", async () => {
    const controller = new AbortController();
    const { deps, patches } = fakes({
      onCreate: () => {
        throw problem(429, "rate-limited", { retryAfterMs: 30_000 });
      },
    });
    deps.sleep = abortingSleep(controller);
    const out = await savePairings({ decisions: [create("A")], ledger: new CreatedExerciseLedger(), signal: controller.signal }, deps);
    expect(out).toEqual({ ok: false, message: HEVY_COPY.aborted, stage: "create" });
    expect(patches).toEqual([]);
  });
});

describe("Minor 187 — a failed refresh is a result, not a throw", () => {
  it("on a retry, a refresh that rejects stops before any create or pair", async () => {
    const { deps, patches } = fakes();
    deps.refresh = vi.fn(async () => {
      throw new Error("catalog refresh failed");
    });
    const ledger = new CreatedExerciseLedger();
    ledger.startAttempt([]);
    const out = await savePairings({ decisions: [create("A")], ledger }, deps);
    expect(out).toEqual({ ok: false, message: MAPPING_SAVE_FAILED, stage: "refresh" });
    expect(deps.createCustom).not.toHaveBeenCalled();
    expect(patches).toEqual([]);
  });

  it("on a retry made offline, a refresh that rejects says offline (refactor 2 F §2.2)", async () => {
    const { deps, patches } = fakes();
    deps.refresh = vi.fn(async () => {
      throw new Error("catalog refresh failed");
    });
    deps.isOnline = () => false;
    const ledger = new CreatedExerciseLedger();
    ledger.startAttempt([]);
    const out = await savePairings({ decisions: [create("A")], ledger }, deps);
    expect(out).toEqual({ ok: false, message: MAPPING_OFFLINE, stage: "refresh" });
    expect(deps.createCustom).not.toHaveBeenCalled();
    expect(patches).toEqual([]);
  });

  it("minor 1190: a network refresh failure while the device says online says offline", async () => {
    const { deps, patches } = fakes();
    deps.refresh = vi.fn(async () => {
      throw new CatalogRefreshError({ network: true, requestId: "req-n" });
    });
    const ledger = new CreatedExerciseLedger();
    ledger.startAttempt([]);
    const out = await savePairings({ decisions: [create("A")], ledger }, deps);
    expect(out).toEqual({ ok: false, message: MAPPING_OFFLINE, stage: "refresh" });
    expect(patches).toEqual([]);
  });
});

describe("minor 1144 — a failed create is reported by the rule (20.0 §9)", () => {
  const failing = (error: unknown) => fakes({ onCreate: () => void (() => { throw error; })() });

  it("refactor 2 PR 3a §3.4: a 500 on create is expected: the sentence shows, nothing is reported", async () => {
    const error = problem(500, "internal");
    const { deps } = failing(error);
    const out = await savePairings({ decisions: [create("A")], ledger: new CreatedExerciseLedger() }, deps);
    expect(out).toEqual({ ok: false, message: createFailed("New A"), stage: "create" });
    expect(observability.reportError).not.toHaveBeenCalled();
  });

  it("minor 1144: a planted key thrown as an Error message never reaches the report", async () => {
    const { deps } = failing(new Error("api-key 5ec7e7a1-0b5e-4c3d-9a8f-1234deadbeef"));
    await savePairings({ decisions: [create("A")], ledger: new CreatedExerciseLedger() }, deps);
    expect(observability.reportError).toHaveBeenCalledTimes(1);
    const [err, tags] = observability.reportError.mock.calls[0] as [Error, Record<string, unknown>];
    // Refactor 2 PR 3a §3.4: reported as itself under hevy; §3.1: what leaves the seam is its description.
    expect(tags).toEqual({ source: "hevy", op: "create-exercise" });
    expect(JSON.stringify([describeError(err), tags])).not.toContain("5ec7e7a1");
  });

  it("minor 1144: an expected failure is not reported", async () => {
    for (const error of [problem(422, "validation"), ApiError.network("r", new Error("down"))]) {
      const { deps } = failing(error);
      await savePairings({ decisions: [create("A")], ledger: new CreatedExerciseLedger() }, deps);
    }
    expect(observability.reportError).not.toHaveBeenCalled();
  });

  it("final review: a 4xx the exercise errors don't name (a 400, a bare 403) is not reported, as §9's 'non-4xx' says", async () => {
    for (const error of [problem(400, "bad-request"), problem(403, "forbidden")]) {
      const { deps } = failing(error);
      const out = await savePairings({ decisions: [create("A")], ledger: new CreatedExerciseLedger() }, deps);
      expect(out).toEqual({ ok: false, message: createFailed("New A"), stage: "create" });
    }
    expect(observability.reportError).not.toHaveBeenCalled();
  });
});
