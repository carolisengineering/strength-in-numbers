import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { lineageRootId, translateHevyRoutine } from "@sin/core";

import { ApiError } from "../../../api";
import { CreatedExerciseLedger } from "../../catalog/createdExerciseLedger";
import { catalogSynced } from "../../catalog/catalogSynced";
import { useCatalog } from "../../catalog/useCatalog";
import { ME_QUERY_KEY, useMe } from "../../me/useMe";
import { applyImportedCaches } from "../../records/cache";
import { HevyError, reportHevyError } from "../client/hevyErrors";
import { useHevyMapping } from "../mapping/useHevyMapping";
import { fetchHevyTemplates } from "../mapping/useHevyTemplates";
import { initialPairingCards, savePairings } from "../pairing";
import { useSavePairingsDeps } from "../pairing/useSavePairingsDeps";
// Spec 20.1 D11 / D16 (owner ruling 2026-10-29): the one file in features/hevy that may use the routines list and create.
import { useRoutines } from "../../routines/queries";
import { useCreateRoutine } from "../../routines/useRoutineMutations";
import { useHevyClient } from "../useHevyClient";
import { useHevyKey } from "../useHevyKey";
import { useHevyStatus } from "../useHevyStatus";
import { createRoutines } from "./createRoutines";
import { deviceZone } from "./deviceZone";
import { finishImport, needsFinish } from "./finishImport";
import {
  importSession,
  initialImportState,
  isSummaryStale,
  nextStepAfterRoutines,
  pickedRoutines,
  type ImportState,
  type ReadFailure,
} from "./importSession";
import { ImportIo } from "./importIo";
import { importWait } from "./importWait";
import { hevyReportable } from "../client/hevyErrors";
import { ADD_KEY_FIRST, CHECK_OFFLINE, IMPORT_UNAVAILABLE, MAPPING_UNAVAILABLE } from "./messages";
import { runBatches, runImport } from "./runImport";
import { runDryRun } from "./dryRun";
import { ImportReplyError, useHevyImportClient } from "./hevyImportClient";
import { sortNewestFirst, toImportWorkout } from "./importRequest";
import { readHevy, ReadStageError, type ReadStage } from "./readHevy";
import { routineNameKey, tickAllInFolder, toggle, type PickContext, type RoutineGroup } from "./routinePicks";

/** AC28: the run can start only with a `200` status, a stored key, a loaded mapping and a summary that isn't stale. */
export function canStartRun(ctx: { statusOk: boolean; hasKey: boolean; mappingOk: boolean; stale: boolean }): boolean {
  return ctx.statusOk && ctx.hasKey && ctx.mappingOk && !ctx.stale;
}

/**
 * Spec 20.1 §6.1: wires the import's I/O to the reducer. One `AbortController` per I/O, aborted on unmount and on
 * Cancel; every I/O result carries the generation it started under. The Hevy data lives only here, in memory, and
 * goes when the screen unmounts (AC15).
 */
export function useImportSession() {
  const [state, dispatch] = useReducer(importSession, initialImportState);
  const client = useHevyClient();
  const queryClient = useQueryClient();
  const mapping = useHevyMapping();
  const catalog = useCatalog();
  // Minor 1331: this visit's refresh, not the stored copy, decides that a paired exercise is missing.
  const synced = catalogSynced(catalog.state);
  const routinesList = useRoutines();
  const saveDeps = useSavePairingsDeps();
  /** One ledger per screen mount (never stored), so a second Continue reuses what an earlier one created. */
  const [saveLedger] = useState(() => new CreatedExerciseLedger()); // built once (minor 1302)
  const importClient = useHevyImportClient();
  /** The run state: the I/O controller, template ownership, the generation, the dry run, the runner and Stop. */
  const [io] = useState(() => new ImportIo(queryClient));
  const stateRef = useRef<ImportState>(state);
  stateRef.current = state;

  const stopIo = useCallback(() => io.stopIo(), [io]);

  useEffect(() => stopIo, [stopIo]);

  const nextGeneration = useCallback(() => io.nextGeneration(stateRef.current.generation), [io]);

  const runRead = useCallback(
    (gen: number, from?: ReadStage, previous?: ReadFailure) => {
      if (client === null) {
        dispatch({ type: "readFailed", generation: gen, failure: { kind: "bad_key" } });
        return;
      }
      const reading = io.beginIo();
      const templates = () => {
        const handle = fetchHevyTemplates(queryClient, client);
        io.ownTemplates(handle);
        return handle.promise;
      };
      readHevy(client, {
        signal: reading.signal,
        templates,
        ...(from ? { from } : {}),
        ...(previous?.kind === "stage" ? { previous: previous.partial } : {}),
        onProgress: (progress) => dispatch({ type: "readProgress", generation: gen, progress }),
      }).then(
        (read) => {
          if (!reading.signal.aborted) dispatch({ type: "readDone", generation: gen, read });
        },
        (err: unknown) => {
          if (reading.signal.aborted) return;
          if (err instanceof ReadStageError) {
            // Through reportHevyError, which marks the failure, so a template read watching the same key wouldn't repeat it.
            if (err.cause.kind === "server") reportHevyError(err.cause, { source: "hevy-import", op: "read" });
            const cause = err.cause.kind === "network" ? "network" : "other";
            dispatch({ type: "readFailed", generation: gen, failure: { kind: "stage", stage: err.stage, cause, partial: err.partial } });
          } else if (err instanceof HevyError && err.kind === "bad_key") {
            dispatch({ type: "readFailed", generation: gen, failure: { kind: "bad_key" } });
          } else {
            if (hevyReportable(err)) reportHevyError(err, { source: "hevy-import", op: "read" });
            dispatch({ type: "readFailed", generation: gen, failure: { kind: "unexpected_reply" } });
          }
        },
      );
    },
    [client, queryClient, io],
  );

  const start = useCallback(() => {
    const gen = nextGeneration();
    dispatch({ type: "start", generation: gen });
    runRead(gen);
  }, [runRead, nextGeneration]);

  /** AC5 **Try again**: restarts the failed stage with what was read before it. */
  const retryRead = useCallback(() => {
    const failure = stateRef.current.readError;
    const gen = nextGeneration();
    dispatch({ type: "retryRead", generation: gen });
    runRead(gen, failure?.kind === "stage" ? failure.stage : undefined, failure ?? undefined);
  }, [runRead, nextGeneration]);

  const cancel = useCallback(() => {
    stopIo();
    nextGeneration();
    dispatch({ type: "cancel" });
  }, [stopIo, nextGeneration]);

  /** Leaves the routines step (or a skipped markers step) for markers, names or checking. */
  const flowContext = useMemo(
    () => (mapping.data !== undefined && synced ? { mapping: mapping.data, catalog: { visible: catalog.visible, synced } } : null),
    [mapping.data, synced, catalog.visible],
  );
  useEffect(() => {
    if (state.step !== "preparing" || flowContext === null) return;
    const next = nextStepAfterRoutines(state, flowContext);
    if (next.step === "names") {
      dispatch({ type: "goto", step: "names", needs: next.needs, cards: initialPairingCards(next.needs, catalog.visible) });
    } else {
      dispatch({ type: "goto", step: next.step });
    }
  }, [state, flowContext, catalog.visible]);

  // AC7: the cap room and the names SIN already holds, from the routines list.
  const existingNames = useMemo(() => new Set((routinesList.data ?? []).map((r) => routineNameKey(r.name))), [routinesList.data]);
  const routinesById = useMemo(() => new Map((state.read?.routines ?? []).map((r) => [r.id, r])), [state.read]);
  const pickContext: PickContext = useMemo(
    () => ({ picks: state.picks, existingNames, routineCount: routinesList.data?.length ?? 0, routinesById }),
    [state.picks, existingNames, routinesList.data, routinesById],
  );
  const toggleRoutine = useCallback((id: string) => dispatch({ type: "picks", picks: toggle(pickContext.picks, id, pickContext) }), [pickContext]);
  const tickAll = useCallback((group: RoutineGroup) => dispatch({ type: "picks", picks: tickAllInFolder(pickContext.picks, group, pickContext) }), [pickContext]);
  /** Leaves routines (or markers, once the sheet closes): the preparing step decides what comes next. */
  const continueFlow = useCallback(() => dispatch({ type: "goto", step: "preparing" }), []);
  const skipMarkers = useCallback(() => dispatch({ type: "markersSkip" }), []);
  // Stable: PairingCards reports validity from an effect that depends on this callback.
  const onCards = useCallback((cards: ImportState["cards"]) => dispatch({ type: "namesCards", cards }), []);
  const onValidity = useCallback((v: { valid: boolean; decisions: NonNullable<ImportState["decisions"]> }) => dispatch({ type: "namesValidity", ...v }), []);

  /** AC10: creates the new exercises one at a time and saves the pairs; leaving the screen stops further creates. */
  const saveNames = useCallback(async () => {
    const decisions = stateRef.current.decisions;
    if (decisions === null || stateRef.current.step !== "names") return;
    const save = io.beginIo();
    const creates = decisions.filter((d) => d.action === "create").length;
    dispatch({ type: "namesSaving" });
    const result = await savePairings(
      { decisions, ledger: saveLedger, signal: save.signal, onProgress: (p) => dispatch({ type: "namesProgress", ...p }) },
      saveDeps,
    );
    if (save.signal.aborted) return;
    io.ioSettled();
    if (!result.ok) {
      // AC10: what was created stays and is reused. Its card now picks that exercise, because as a New card the name
      // would read as already taken and hold Continue. Minor 240: only while the card still asks for that name; one
      // renamed since keeps its New choice.
      const cards = stateRef.current.cards.map((card) => {
        const made = card.selected === "new" ? saveLedger.madeFor(card.templateId, card.newValue.name) : undefined;
        return made !== undefined ? { ...card, selected: "picked" as const, pickedId: made } : card;
      });
      dispatch({ type: "namesCards", cards });
      dispatch({ type: "namesFailed", message: result.message });
      return;
    }
    // AC24: the catalog is refreshed once after exercises were created.
    if (creates > 0 || saveLedger.size > 0) await catalog.refresh(true);
    dispatch({ type: "namesSaved", created: saveLedger.size });
  }, [saveDeps, io, catalog, saveLedger]);

  /**
   * AC11: the summary's dry run, against the mapping as saved now. Unreadable workouts (AC6, O2) are never sent; the
   * rest go newest first. The mapping reference is kept for the stale rule (AC28).
   */
  const runCheck = useCallback(() => {
    const current = stateRef.current;
    if (current.read === null || mapping.data === undefined) return;
    const check = io.beginIo();
    io.checking = true;
    const gen = nextGeneration();
    const zone = deviceZone();
    const unreadable: string[] = [];
    const workouts = sortNewestFirst([...current.read.workouts.values()]).flatMap((w) => {
      const built = toImportWorkout(w, { zone });
      if (built.ok) return [built.workout];
      unreadable.push(w.id);
      return [];
    });
    dispatch({ type: "checkStart", generation: gen, mapping: mapping.data, unreadable });
    // Minor 273: these handlers clear `checking` before testing `aborted`; harmless while no control leaves the
    // checking step mid-check (minor 246). If one is added, keep the run's controller on `ImportIo` and clear
    // `checking` only for its own run.
    runDryRun(importClient, workouts, { signal: check.signal, onProgress: (done, total) => dispatch({ type: "checkProgress", generation: gen, done, total }) }).then(
      (results) => {
        io.checking = false;
        if (!check.signal.aborted) dispatch({ type: "checked", generation: gen, results });
      },
      (err: unknown) => {
        io.checking = false;
        if (check.signal.aborted) return;
        const network = err instanceof ApiError && err.isNetworkError;
        const failure = err instanceof ImportReplyError ? "reply" : network ? "network" : "failed";
        if (hevyReportable(err)) reportHevyError(err, { source: "hevy-import", op: "summary" });
        dispatch({ type: "checkFailed", generation: gen, failure });
      },
    );
  }, [mapping.data, importClient, io, nextGeneration]);

  useEffect(() => {
    if (state.step !== "checking" || state.results !== null || state.summaryError !== null || io.checking) return;
    runCheck();
  }, [state.step, state.results, state.summaryError, runCheck, io]);

  /** Back to an earlier step: anything in flight stops first, so a late reply can't land on the step left. */
  const back = useCallback(
    (to: ImportState["step"]) => {
      stopIo();
      io.checking = false;
      dispatch({ type: "back", to });
    },
    [stopIo, io],
  );

  /**
   * AC13 **Back to names**: an `unpaired` result means the mapping changed since it was read (a pair removed, an
   * exercise retired), so read it again before the flow derives the needs.
   */
  const backToNames = useCallback(async () => {
    const reread = io.beginIo();
    await mapping.refetch();
    // A Back, Cancel or unmount while the mapping was read wins: the late answer moves nothing.
    if (reread.signal.aborted || stateRef.current.step !== "summary") return;
    io.ioSettled();
    dispatch({ type: "goto", step: "preparing" });
  }, [mapping, io]);

  const recheck = useCallback(() => {
    io.checking = false;
    dispatch({ type: "recheck" });
  }, [io]);

  // ---- Phase B: the run, the finish, the routines (AC16–AC28) ----

  const status = useHevyStatus();
  const hevyKey = useHevyKey();
  const me = useMe();
  const createRoutine = useCreateRoutine();
  /** Aborted on unmount only: a Stop has its own signal. A fresh one per mount (StrictMode re-mounts in dev). */
  const alive = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    alive.current = controller;
    return () => controller.abort();
  }, []);
  const [stopping, setStopping] = useState(false);
  const current = { status: status.data, refetchStatus: status.refetch, mapping: mapping.data, rows: catalog.state.rows, unit: me.data?.unitPreference, create: createRoutine.mutateAsync };
  const latest = useRef(current);
  latest.current = current;

  const stale = isSummaryStale(state, mapping.data);
  const startContext = { statusOk: status.isSuccess, hasKey: hevyKey.hasKey, mappingOk: mapping.isSuccess, stale };
  const startRef = useRef(startContext);
  startRef.current = startContext;
  const statusBlocked = status.error instanceof ApiError && status.error.isNetworkError ? CHECK_OFFLINE : IMPORT_UNAVAILABLE;
  const importBlocked = !hevyKey.hasKey ? ADD_KEY_FIRST : !status.isSuccess ? statusBlocked : !mapping.isSuccess ? MAPPING_UNAVAILABLE : null;

  /** AC22, AC23: the finish when needed (it waits on the lane for any batch in flight), then the ticked routines. */
  const wrapUp = useCallback(
    async (signal: AbortSignal) => {
      // AC22: with no create of its own, the run asks the server (not the cached status) whether the records are
      // stale — a batch whose reply was lost after it committed comes back `already_imported` on the re-send. A
      // failed read finishes anyway: a finish with nothing stale is harmless.
      // The step leaves "running" first, so a Stop is no longer offered once nothing is left to stop.
      dispatch({ type: "finishStart" });
      let stale = latest.current.status?.recordsStale === true;
      if (!io.results.some((r) => r.outcome === "create")) {
        const fresh = await latest.current.refetchStatus();
        if (signal.aborted) return;
        stale = fresh.isSuccess ? fresh.data.recordsStale : true;
      }
      if (needsFinish(io.results, { recordsStale: stale })) {
        const outcome = await finishImport(importClient);
        // AC24: a finish that lands after the screen is gone still refreshes what it changed.
        if (outcome === "ok") applyImportedCaches(queryClient);
        if (signal.aborted) return;
        dispatch({ type: "finishDone", ok: outcome === "ok" });
      } else {
        dispatch({ type: "finishSkipped" });
      }
      const picked = pickedRoutines(stateRef.current);
      if (picked.length === 0) return dispatch({ type: "toDone" });
      dispatch({ type: "routinesStart", total: picked.length });
      const { mapping: saved, rows, unit } = latest.current;
      const ctx: Parameters<typeof translateHevyRoutine>[1] = {
        pairs: new Map((saved?.pairs ?? []).map((p) => [p.hevyTemplateId, p])),
        // Every synced row, not only the visible ones: a fork's origin counts too (as the server loads it).
        exercises: new Map(rows.map((row) => [row.id, { name: row.name, modality: row.modality, active: row.isActive, rootId: lineageRootId(row) }])),
        unit: unit ?? "kg",
      };
      const outcomes = await createRoutines(picked, {
        // D11: the existing create, `{ body }` only — never `oneOff`.
        create: (body) => latest.current.create({ body }),
        translate: (routine) => translateHevyRoutine(routine, ctx),
        sleep: importWait,
        signal,
        onProgress: (done, total) => dispatch({ type: "routinesProgress", done, total }),
      });
      if (signal.aborted) return;
      dispatch({ type: "routinesDone", outcomes });
    },
    [importClient, queryClient, io],
  );

  /**
   * Minor 250: a runner that throws (no I/O path is expected to: each catches its own) is reported and leaves the
   * screen with a way on — stopped while sending, else the done screen — never on a busy step with the leave guard on.
   */
  const runSafely = useCallback(async (body: (signal: AbortSignal) => Promise<void>) => {
    const signal = alive.current.signal;
    try {
      await body(signal);
    } catch (err) {
      reportHevyError(err, { source: "hevy-import", op: "run" });
      if (!signal.aborted) dispatch({ type: "runFailed" });
    } finally {
      io.end();
    }
  }, [io]);

  /** AC16–AC20: drives `runImport` from batch `from`; a late event of an older generation is dropped by the reducer. */
  const drive = useCallback(
    async (gen: number, from: number, signal: AbortSignal) => {
      const stopSignal = io.armStop();
      const batches = io.batches;
      let ended = false;
      try {
        await runImport(
          { importBatch: (body, s) => importClient.importBatch(body, s), sleep: importWait, signal, stopSignal, shouldStop: () => io.shouldStop() },
          batches,
          from,
          {
            batchDone: (index, results) => {
              io.addResults(results);
              dispatch({ type: "batchDone", generation: gen, results, nextDate: batches[index + 1]?.[0]?.startTime ?? null });
            },
            paused: (_index, reason, err) => {
              if (hevyReportable(err)) reportHevyError(err, { source: "hevy-import", op: "batch" });
              dispatch({ type: "runPaused", generation: gen, reason });
            },
            stopped: (_index, reason, err) => {
              if (err !== undefined && hevyReportable(err)) reportHevyError(err, { source: "hevy-import", op: "batch" });
              // O3 / D19: a deleted account hands over to the layout (CLAUDE.md "Account lifecycle UI").
              if (err instanceof ApiError && err.status === 403 && err.type === "account-deleted") void queryClient.invalidateQueries({ queryKey: ME_QUERY_KEY });
              dispatch({ type: "runStopped", generation: gen, reason });
            },
            ended: () => {
              ended = true;
            },
          },
        );
      } finally {
        io.disarmStop();
        setStopping(false);
      }
      // AC24: what the run wrote is on the server now (a batch in flight always lands first), even if the screen is gone.
      applyImportedCaches(queryClient);
      if (signal.aborted || !ended) return;
      await wrapUp(signal);
    },
    [importClient, queryClient, wrapUp, io],
  );

  /** AC16 **Import**: the dry run's `create` and `duplicate` workouts, newest first, in real batches. */
  const run = useCallback(() => {
    const current = stateRef.current;
    if (current.step !== "summary" || current.results === null || current.read === null || !canStartRun(startRef.current)) return;
    if (!io.tryBegin()) return;
    io.startRun(runBatches(current.results, current.read.workouts, deviceZone()));
    const total = io.batches.reduce((n, b) => n + b.length, 0);
    const gen = nextGeneration();
    dispatch({ type: "runStart", generation: gen, total, batchDate: io.batches[0]?.[0]?.startTime ?? null });
    void runSafely((signal) => drive(gen, 0, signal));
  }, [drive, runSafely, io, nextGeneration]);

  /** AC19 / AC20 **Resume**: re-sends from the first batch not done (the failed one); the server skips what landed. */
  const resume = useCallback(() => {
    const current = stateRef.current;
    if ((current.step !== "paused" && current.step !== "stopped") || current.run === null) return;
    if (!io.tryBegin()) return;
    const gen = nextGeneration();
    const from = current.run.batchesDone;
    dispatch({ type: "resume", generation: gen });
    void runSafely((signal) => drive(gen, from, signal));
  }, [drive, runSafely, io, nextGeneration]);

  /** AC20 **Stop**: the batch in flight finishes, then the run stops; a pending wait ends at once. */
  const stop = useCallback(() => {
    const current = stateRef.current;
    if (current.step === "paused") {
      dispatch({ type: "runStopped", generation: current.generation, reason: { kind: "user" } });
      return;
    }
    if (current.step !== "running") return;
    io.requestStop();
    setStopping(true);
  }, [io]);

  /** AC20 / §6.8 **Finish up** after a stop: the finish if needed, then the routines, then done. */
  const finishUp = useCallback(() => {
    if (stateRef.current.step !== "stopped" || !io.tryBegin()) return;
    void runSafely(wrapUp);
  }, [wrapUp, runSafely, io]);

  /** AC22 **Try again** on the done screen. */
  const retryFinish = useCallback(() => {
    if (stateRef.current.step !== "done" || !io.tryBegin()) return;
    void runSafely(async (signal) => {
      dispatch({ type: "finishStart" });
      const outcome = await finishImport(importClient);
      if (outcome === "ok") applyImportedCaches(queryClient);
      if (signal.aborted) return;
      dispatch({ type: "finishDone", ok: outcome === "ok" });
    });
  }, [importClient, queryClient, runSafely, io]);

  /** AC19: coming back online while paused offers Resume (it never resumes by itself). */
  const [backOnline, setBackOnline] = useState(false);
  useEffect(() => {
    setBackOnline(false);
    if (state.step !== "paused") return;
    const onOnline = () => setBackOnline(true);
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [state.step]);

  return {
    run,
    resume,
    stop,
    stopping,
    finishUp,
    retryFinish,
    backOnline,
    importBlocked,
    canImport: canStartRun(startContext),
    state,
    recheck,
    back,
    backToNames,
    start,
    cancel,
    retryRead,
    routinesList,
    pickContext,
    toggleRoutine,
    tickAll,
    continueFlow,
    skipMarkers,
    onCards,
    onValidity,
    saveNames,
    mapping,
    /** The mapping, or the first catalog sync, failed while the flow waited for it. */
    preparingFailed: state.step === "preparing" && (mapping.isError || (!synced && catalog.state.status === "error")),
    retryPreparing: () => {
      if (mapping.isError) void mapping.refetch();
      if (!synced) void catalog.refresh(true);
    },
  };
}
