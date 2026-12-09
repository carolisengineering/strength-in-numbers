import type { QueryClient } from "@tanstack/react-query";
import type { HevyImportResult, HevyImportWorkout } from "@sin/core";

import { HEVY_KEYS } from "../keys";
import type { TemplatesRead } from "../mapping/useHevyTemplates";

/**
 * The Hevy import's run state (refactor PR 14a): what `useImportSession` used to keep in eight refs. One instance per
 * screen mount; React-free, and it keeps no `dispose`, so StrictMode's unmount and remount leave it working. An unmount
 * aborts the hook's `alive` controller (the runner) and, through `stopIo`, the open I/O and an owned template read; the
 * class only skips a `dispose` (minor 995).
 */
export class ImportIo {
  readonly #queryClient: QueryClient;
  /** One I/O abort controller: a read, a dry run, a names save or a mapping re-read. */
  #controller: AbortController | null = null;
  /** Minors 231, 245, 272: this import's latest template read; the shared read is canceled only while it owns it. */
  #templates: Pick<TemplatesRead, "owned"> | null = null;
  /** Counts ahead of the reducer's generation, which lags a render. */
  #generation = 0;
  /** AC20: one runner at a time (a run, a resume, a finish up or a finish retry). */
  #busy = false;
  #stopRequested = false;
  #stopController: AbortController | null = null;
  #batches: HevyImportWorkout[][] = [];
  /** The run's results as the runner reports them (the reducer's copy lags a render behind the last batch). */
  #results: HevyImportResult[] = [];

  /** One dry run at a time. */
  checking = false;

  constructor(queryClient: QueryClient) {
    this.#queryClient = queryClient;
  }

  /** Stops whatever I/O is open, then opens and holds a new controller. */
  beginIo(): AbortController {
    this.stopIo();
    const io = new AbortController();
    this.#controller = io;
    return io;
  }

  /** Forgets the held controller once its I/O has settled, so a later stop aborts nothing that ran. */
  ioSettled(): void {
    this.#controller = null;
  }

  /** Aborts the open I/O, and cancels the template read only while this import owns it. */
  stopIo(): void {
    this.#controller?.abort();
    this.#controller = null;
    if (this.#templates?.owned()) void this.#queryClient.cancelQueries({ queryKey: HEVY_KEYS.templates });
    this.#templates = null;
  }

  ownTemplates(read: Pick<TemplatesRead, "owned"> | null): void {
    this.#templates = read;
  }

  /** The next generation, never behind the reducer's or an earlier one. */
  nextGeneration(stateGeneration: number): number {
    this.#generation = Math.max(this.#generation, stateGeneration) + 1;
    return this.#generation;
  }

  /** False while a runner holds it; else takes it. */
  tryBegin(): boolean {
    if (this.#busy) return false;
    this.#busy = true;
    return true;
  }

  end(): void {
    this.#busy = false;
  }

  startRun(batches: HevyImportWorkout[][]): void {
    this.#batches = batches;
    this.#results = [];
  }

  get batches(): HevyImportWorkout[][] {
    return this.#batches;
  }

  addResults(results: readonly HevyImportResult[]): void {
    this.#results = [...this.#results, ...results];
  }

  get results(): readonly HevyImportResult[] {
    return this.#results;
  }

  /** Stop's own signal, apart from unmount and from the I/O controller. */
  armStop(): AbortSignal {
    const stop = new AbortController();
    this.#stopController = stop;
    this.#stopRequested = false;
    return stop.signal;
  }

  requestStop(): void {
    this.#stopRequested = true;
    this.#stopController?.abort();
  }

  shouldStop(): boolean {
    return this.#stopRequested;
  }

  disarmStop(): void {
    this.#stopController = null;
  }
}
