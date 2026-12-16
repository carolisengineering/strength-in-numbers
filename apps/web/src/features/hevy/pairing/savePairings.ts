import type { CreateExercise, Exercise, HevyMapping } from "@sin/core";

import { ApiError } from "../../../api";
import type { CreatedExerciseLedger } from "../../catalog/createdExerciseLedger";
import { EXERCISE_LIMIT_MESSAGE } from "../../catalog/fieldErrors";
import { catalogNameIndex } from "../../catalog/nameIndex";
import { CatalogRefreshError } from "../../catalog/refreshCatalogOrThrow";
import { classifyExerciseError } from "../../exercises/exerciseErrors";
import { hevyReportable, reportHevyError } from "../client/hevyErrors";
import type { PairInput } from "../mapping/useMappingMutations";
import { reportMappingFailure } from "../mapping/useMappingMutations";
import { HEVY_COPY, MAPPING_OFFLINE, MAPPING_SAVE_FAILED, createFailed, mappingRateLimited } from "../messages";
import type { PairingDecision } from "./pairingCards";

/**
 * Spec 20.0 AC28, AC29, §6.6, React-free: the pairing cards' decisions written to SIN. New exercises are created one
 * at a time, at least `CREATE_GAP_MS` apart (under the exercise write group's 15 a minute, D7), then every pair goes
 * in `PATCH` batches of `PAIR_BATCH_MAX`. Nothing is written until the parent calls this (AC29); a create that fails
 * stops before any pair is written. A retry refreshes the catalog first and reuses what an earlier attempt made, so a
 * lost response never makes the same exercise twice (AC29, the routine import's rule).
 */

export const CREATE_GAP_MS = 4_000;
export const PAIR_BATCH_MAX = 200;

export interface SavePairingsDeps {
  createCustom(input: CreateExercise): Promise<Exercise>;
  refresh(force: boolean): Promise<void>;
  visibleRows(): readonly Exercise[];
  patchMapping(body: { upsert: PairInput[] }): Promise<HevyMapping>;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  now(): number;
  isOnline(): boolean;
}

export type SavePairingsResult = { ok: true; mapping: HevyMapping } | { ok: false; message: string; stage: "refresh" | "create" | "pairs" };

function createFailure(error: unknown, name: string): SavePairingsResult {
  const kind = classifyExerciseError(error);
  if (kind === "network") return { ok: false, message: MAPPING_OFFLINE, stage: "create" };
  if (kind === "limit") return { ok: false, message: EXERCISE_LIMIT_MESSAGE, stage: "create" };
  if (kind === "rate-limited") return { ok: false, message: mappingRateLimited(error instanceof ApiError ? error.retryAfterMs : null), stage: "create" };
  // Refactor 2 PR 3a §3.4: only what isn't an ApiError (the app's own throw) is reported; a 4xx the exercise errors
  // don't name and a 5xx from this app's API are expected.
  if (hevyReportable(error)) reportHevyError(error, { source: "hevy", op: "create-exercise" });
  return { ok: false, message: createFailed(name), stage: "create" };
}

const stopped: SavePairingsResult = { ok: false, message: HEVY_COPY.aborted, stage: "create" };

export async function savePairings(
  args: {
    decisions: readonly PairingDecision[];
    /** What earlier attempts created, keyed by Hevy template id. Lives as long as the screen that saves. */
    ledger: CreatedExerciseLedger;
    signal?: AbortSignal;
    onProgress?: (p: { created: number; total: number }) => void;
  },
  deps: SavePairingsDeps,
): Promise<SavePairingsResult> {
  const { decisions, ledger, signal, onProgress } = args;
  const attempt = ledger.startAttempt(deps.visibleRows());
  // An earlier attempt's response may have been lost: look at the list again before creating anything.
  if (attempt.retry) {
    try {
      await deps.refresh(true);
    } catch (error) {
      // Minor 187: without a fresh list a retry could make an exercise twice; stop, and say so. Offline is the
      // device's word, or a refresh that failed on the network while the device said online (minor 1190).
      const offline = !deps.isOnline() || (error instanceof CatalogRefreshError && error.network);
      return { ok: false, message: offline ? MAPPING_OFFLINE : MAPPING_SAVE_FAILED, stage: "refresh" };
    }
  }
  const index = catalogNameIndex(attempt.retry ? deps.visibleRows() : []);

  const creates = decisions.filter((d): d is Extract<PairingDecision, { action: "create" }> => d.action === "create");
  const ids = new Map<string, string>();
  let lastCreateAt: number | null = null;
  // The shared sleep rejects when the signal aborts; that is a stop (checked right after), not a failed create.
  const wait = async (ms: number) => {
    try {
      await deps.sleep(ms, signal);
    } catch (error) {
      if (!signal?.aborted) throw error;
    }
  };
  let done = 0;
  for (const d of creates) {
    if (signal?.aborted) return stopped;
    const reused = ledger.resolve(d.template.id, d.create.name, index, attempt);
    if (reused !== undefined) {
      ids.set(d.template.id, reused);
    } else {
      // D7: creates at least CREATE_GAP_MS apart.
      if (lastCreateAt !== null) {
        const gap = CREATE_GAP_MS - (deps.now() - lastCreateAt);
        if (gap > 0) await wait(gap);
        if (signal?.aborted) return stopped;
      }
      let created: Exercise;
      try {
        try {
          created = await deps.createCustom(d.create);
        } catch (error) {
          // One retry after a 429, once its Retry-After has passed.
          if (!(error instanceof ApiError) || error.status !== 429) throw error;
          await wait(Math.max(error.retryAfterMs ?? CREATE_GAP_MS, CREATE_GAP_MS));
          if (signal?.aborted) return stopped;
          created = await deps.createCustom(d.create);
        }
      } catch (error) {
        return createFailure(error, d.create.name);
      }
      lastCreateAt = deps.now();
      // Recorded even if this attempt was aborted meanwhile: the exercise exists, and the next attempt reuses it.
      // Attempts run one at a time (`io.beginIo`), so no newer attempt can have resolved this key (minor 1304).
      ledger.record(d.template.id, created.id, d.create.name);
      ids.set(d.template.id, created.id);
    }
    done += 1;
    onProgress?.({ created: done, total: creates.length });
  }
  if (signal?.aborted) return stopped;

  // Every pair is written with exportAs false: the server promotes an exercise's first pairing (19.0 AC24).
  const pairs: PairInput[] = decisions.map((d) => {
    const base = { hevyTemplateId: d.template.id, hevyTitle: d.template.title, hevyType: d.template.type, exportAs: false };
    if (d.action === "skip") return { ...base, role: "skip", exerciseId: null, measureRule: null };
    const exerciseId = d.action === "pair" ? d.exerciseId : ids.get(d.template.id)!;
    return { ...base, role: "exercise", exerciseId, measureRule: d.rule };
  });
  let mapping: HevyMapping | null = null;
  for (let i = 0; i < pairs.length; i += PAIR_BATCH_MAX) {
    try {
      mapping = await deps.patchMapping({ upsert: pairs.slice(i, i + PAIR_BATCH_MAX) });
    } catch (error) {
      return { ok: false, message: reportMappingFailure(error, "mapping-patch"), stage: "pairs" };
    }
  }
  return { ok: true, mapping: mapping ?? { pairs: [], sectionRules: [] } };
}
