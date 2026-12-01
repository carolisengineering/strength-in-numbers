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
 * Turns must not overlap: two `turn()` calls in flight at once both read the same next time and go together. All
 * three callers await each request before the next, as the code before the Pacer did.
 */
export class Pacer {
  #nextAt = -Infinity;
  readonly #gapMs: number;
  readonly #clock: Clock;

  constructor(gapMs: number, clock: Clock) {
    this.#gapMs = gapMs;
    this.#clock = clock;
  }

  /** Wait until the gap since the last turn has passed, then mark this one's start. */
  async turn(): Promise<void> {
    const wait = this.#nextAt - this.#clock.now();
    if (wait > 0) await this.#clock.sleep(wait);
    this.#nextAt = this.#clock.now() + this.#gapMs;
  }

  /** A 429's `Retry-After`: the next turn waits at least `ms` from now, never less than the gap already does. */
  holdFor(ms: number): void {
    this.#nextAt = Math.max(this.#nextAt, this.#clock.now() + ms);
  }
}
