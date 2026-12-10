/** The time source the CLI's paced clients share; tests pass a fake one. */
export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

/**
 * Spaces requests at least `gapMs` apart by start time: the CLI's API calls (`polite.ts`), Auth0 tokens
 * (`tokens-auth0.ts`) and Auth0 management calls (`setup-accounts.ts`). The first turn never waits. Each caller keeps
 * its own retry loop, cap and backoff.
 *
 * Overlapping turns queue: each starts only after the one before has marked its start (minor 863).
 */
export class Pacer {
  #nextAt = -Infinity;
  /** The last turn in the queue; a failed sleep is swallowed here, so it can't jam the turns behind it. */
  #tail: Promise<void> = Promise.resolve();
  readonly #gapMs: number;
  readonly #clock: Clock;

  constructor(gapMs: number, clock: Clock) {
    this.#gapMs = gapMs;
    this.#clock = clock;
  }

  /** Wait for the turns before this one, then until the gap since the last has passed, then mark this one's start. */
  turn(): Promise<void> {
    const next = this.#tail.then(() => this.#take());
    this.#tail = next.catch(() => undefined);
    return next;
  }

  async #take(): Promise<void> {
    // Minor 1318: a holdFor that lands mid-sleep moves the target, so this turn sleeps again until the new one. Only a
    // moved target sleeps again, so a clock that doesn't advance can't loop.
    for (let target = this.#nextAt; ; target = this.#nextAt) {
      const wait = target - this.#clock.now();
      if (wait <= 0) break;
      await this.#clock.sleep(wait);
      if (this.#nextAt === target) break;
    }
    this.#nextAt = this.#clock.now() + this.#gapMs;
  }

  /** A 429's `Retry-After`: the next turn waits at least `ms` from now, never less than the gap already does. */
  holdFor(ms: number): void {
    this.#nextAt = Math.max(this.#nextAt, this.#clock.now() + ms);
  }
}
