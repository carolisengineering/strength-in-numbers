import { normalizeExerciseName } from "@sin/core";

import type { CatalogNameIndex } from "./nameIndex";

/**
 * One Save attempt, from `startAttempt`: `resolve` reads its flag, so two attempts never share one (minor 920). Only
 * the ledger that started it accepts it (minor 1301).
 */
export interface LedgerAttempt {
  readonly retry: boolean;
}

/** One earlier create: the exercise's id and the name it was created under, as a match key (`matchKey`). */
export interface CreatedExercise {
  readonly id: string;
  /** Normalized, or the exact trimmed name for one with no letter or digit (#444). */
  readonly nameKey: string;
}

/**
 * The key two names match on: the normalized name, or, for a name with no letter or digit (which normalizes to ""),
 * its exact trimmed text behind a prefix no normalized name has, so "???" never matches "!!!" (#444).
 */
function matchKey(name: string): string {
  return normalizeExerciseName(name) || `\u0000${name.trim()}`;
}

/**
 * What earlier Save attempts created, so a retry never makes the same exercise twice (Spec 10.4 AC31–AC33, Spec 20.0
 * AC29). The routine import keys it by placeholder id, the Hevy pairing by Hevy template id. Each save holds one for
 * as long as its screen (refactor PR 9); it lives in the neutral `catalog/` folder because `hevy/` may not import
 * `routines/`. Each save keeps its own sequence around it: the limit check, the refresh, the create pacing and the
 * failures stay in the save. Each Save attempt carries its own `LedgerAttempt`, so two attempts never share a flag
 * (minor 920). Attempts still run one at a time (each save's latch): two at once could each miss what the other is
 * creating.
 */
export class CreatedExerciseLedger {
  readonly #created = new Map<string, CreatedExercise>();
  #attempts = 0;
  /** The attempts this ledger started: `resolve` refuses any other, so a made-up retry can't skip `#before` (1301). */
  readonly #issued = new WeakSet<LedgerAttempt>();
  /** The ids in the list when the first attempt began: a name with no letter or digit never adopts one (#444). */
  #before: ReadonlySet<string> = new Set();

  /**
   * Counts a Save attempt and returns it, for `resolve`: a retry when an earlier one was made. `visible` is the list as
   * the attempt begins; only the first attempt's is kept.
   */
  startAttempt(visible: readonly { readonly id: string }[]): LedgerAttempt {
    const retry = this.#attempts > 0;
    if (!retry) this.#before = new Set(visible.map((row) => row.id));
    this.#attempts += 1;
    const attempt: LedgerAttempt = { retry };
    this.#issued.add(attempt);
    return attempt;
  }

  /**
   * The exercise to use for `key` without creating one, or `undefined`. A first attempt resolves nothing: each key is
   * resolved once, before its own create (minor 923). On a retry, an earlier create under the same name is reused while
   * `index` still shows it (it may have been deleted elsewhere); otherwise a row of that name is found (an earlier
   * response may have been lost) and recorded under `key`. A name with no letter or digit is found by its exact trimmed
   * name only, and only a row that is its own (#444): neither in the list when the first attempt began nor held by
   * another key, because the "already exists" and "same name twice" checks skip such names, so an older "???" or another
   * card's "???" may be in the list. `name` is the name as the lifter or Hevy wrote it.
   */
  resolve(key: string, name: string, index: CatalogNameIndex, attempt: LedgerAttempt): string | undefined {
    if (!this.#issued.has(attempt)) throw new Error("resolve was given an attempt this ledger did not start");
    if (!attempt.retry) return undefined;
    const earlier = this.#created.get(key);
    if (earlier && earlier.nameKey === matchKey(name) && index.byId.has(earlier.id)) return earlier.id;
    const nameKey = normalizeExerciseName(name);
    const found = nameKey !== "" ? index.byNameKey.get(nameKey) : this.#ownBlankRow(key, name, index);
    if (found === undefined) return undefined;
    this.record(key, found.id, name);
    return found.id;
  }

  #ownBlankRow(key: string, name: string, index: CatalogNameIndex): { readonly id: string } | undefined {
    const held = new Set<string>();
    for (const [other, made] of this.#created) if (other !== key) held.add(made.id);
    return index.byBlankName.get(name.trim())?.find((row) => !this.#before.has(row.id) && !held.has(row.id));
  }

  /** The id of `key`'s earlier create, only if it was made under `name` (as written); else `undefined`. */
  madeFor(key: string, name: string): string | undefined {
    const made = this.#created.get(key);
    return made && made.nameKey === matchKey(name) ? made.id : undefined;
  }

  /** Remember that `key`'s exercise was created (or found) as `id`, under `name` as written. */
  record(key: string, id: string, name: string): void {
    this.#created.set(key, { id, nameKey: matchKey(name) });
  }

  get(key: string): CreatedExercise | undefined {
    return this.#created.get(key);
  }

  get size(): number {
    return this.#created.size;
  }
}
