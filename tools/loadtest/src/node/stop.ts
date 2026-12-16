/** What can stop a run: Ctrl-C, `kill` (SIGTERM) or a closed terminal (SIGHUP). */
export type StopSignal = "SIGINT" | "SIGTERM" | "SIGHUP";

/** Minor 591: the exit code a run stopped by `kill` or a closed terminal ends with, once its result is written. */
export const STOP_EXIT: Readonly<Record<Exclude<StopSignal, "SIGINT">, number>> = { SIGTERM: 143, SIGHUP: 129 };

/** SIGINTs closer together than this are one Ctrl-C (final review, 16B). */
export const SIGINT_REPEAT_MS = 2000;

/**
 * A run's stop state and rules (refactor 2 PR 4b). `runLoad` passes `handle` to `deps.onStop`, calls `attach` when
 * k6 starts and `k6Finished` when it has exited (or will never start), and asks `stoppedEarly` and `exitOverride`.
 *
 * The stop handler, by phase:
 * - Before k6 starts: the first signal stops the run there. k6 never starts, cleanup runs, no result is written, so a
 *   signal during that cleanup says only that cleanup finishes on its own (minor 700).
 * - While k6 runs: one Ctrl-C can reach the CLI several times (the terminal's process group, tsx's relay), and a
 *   second SIGINT makes k6 abort without writing its summary. Forward one; a deliberate Ctrl-C after
 *   SIGINT_REPEAT_MS aborts. Minor 591: a `kill` (SIGTERM) or a closed terminal (SIGHUP) takes the first Ctrl-C's
 *   path but never sends k6 a second SIGINT: nobody is at the keyboard to mean it (one path, minor 608).
 * - After k6 exited: cleanup always finishes (Node's default would leave accounts half cleaned and no result), so a
 *   signal only says to wait, and the exit is the run's own (minor 606). A signal Node handles before it has seen
 *   k6's exit (k6 has ended, its `exit` event not yet processed) is taken as stopping k6, so a complete run can exit
 *   143 / 129. `exited` resolves on the child's own `exit` event and `k6Finished` is called before any later signal
 *   is handled, so the window is only that gap, which Node can't close (minor 702, accepted).
 * A SIGTERM / SIGHUP that stopped the run (before or during k6) makes the exit 143 / 129.
 */
export class StopController {
  readonly #deps: { now: () => Date; log: (line: string) => void };
  #child: { kill(signal: "SIGINT"): void } | undefined;
  #k6Done = false;
  #stoppedEarly = false;
  #forwardedAt: number | undefined;
  #toldToWait = false;
  #stoppedBy: Exclude<StopSignal, "SIGINT"> | undefined;

  constructor(deps: { now: () => Date; log: (line: string) => void }) {
    this.#deps = deps;
  }

  /** The handler for `deps.onStop`; an arrow property, so it can be passed on unbound. */
  readonly handle = (signal: StopSignal): void => {
    if (this.#k6Done) {
      if (!this.#toldToWait) {
        this.#deps.log(
          this.#stoppedEarly ? "cleanup is running and finishes on its own" : "cleanup is running and finishes on its own; wait for the result",
        );
      }
      this.#toldToWait = true;
      return;
    }
    if (signal !== "SIGINT") this.#stoppedBy ??= signal;
    if (!this.#child) {
      if (!this.#stoppedEarly) this.#deps.log(`stopping before k6 starts (${signal}); cleanup follows`);
      this.#stoppedEarly = true;
      return;
    }
    const t = this.#deps.now().getTime();
    if (this.#forwardedAt !== undefined && (signal !== "SIGINT" || t - this.#forwardedAt < SIGINT_REPEAT_MS)) return;
    if (this.#forwardedAt === undefined) {
      this.#deps.log(
        signal === "SIGINT"
          ? "stopping k6 at the next safe point; Ctrl-C again after 2 s aborts it without a summary"
          : `stopping k6 (${signal}); cleanup and the result follow`,
      );
    }
    this.#forwardedAt = t;
    this.#child.kill("SIGINT");
  };

  /** k6 has started: a signal now goes to it. */
  attach(child: { kill(signal: "SIGINT"): void }): void {
    this.#child = child;
  }

  /** k6 has exited, or was never started: a later signal only says to wait. */
  k6Finished(): void {
    this.#k6Done = true;
  }

  /** A signal arrived before k6 started. */
  get stoppedEarly(): boolean {
    return this.#stoppedEarly;
  }

  /** 143 / 129 when a SIGTERM / SIGHUP stopped the run, else undefined. */
  get exitOverride(): number | undefined {
    return this.#stoppedBy ? STOP_EXIT[this.#stoppedBy] : undefined;
  }
}
