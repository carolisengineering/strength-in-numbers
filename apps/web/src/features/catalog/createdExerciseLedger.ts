import { normalizeExerciseName } from "@sin/core";

import type { CatalogNameIndex } from "./nameIndex";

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
 * failures stay in the save.
 */
export class CreatedExerciseLedger {
  readonly #created = new Map<string, CreatedExercise>();
  #attempts = 0;
  #retry = false;

  /** Counts a Save attempt; returns, and remembers for `resolve`, whether an earlier one was made. */
  startAttempt(): boolean {
    this.#retry = this.#attempts > 0;
    this.#attempts += 1;
    return this.#retry;
  }

  /**
   * The exercise to use for `key` without creating one, or `undefined`. An earlier create under the same name is
   * reused, on a retry only while `index` still shows it (it may have been deleted elsewhere). Otherwise, on a retry,
   * a row of that name is found (an earlier response may have been lost) and recorded under `key`. A first attempt's
   * index is empty, so it never finds by name; a name with no letter or digit is found by its exact trimmed name only
   * (#444). `name` is the name as the lifter or Hevy wrote it.
   */
  resolve(key: string, name: string, index: CatalogNameIndex): string | undefined {
    const earlier = this.#created.get(key);
    if (earlier && earlier.nameKey === matchKey(name) && (!this.#retry || index.byId.has(earlier.id))) return earlier.id;
    if (!this.#retry) return undefined;
    const nameKey = normalizeExerciseName(name);
    const found = nameKey !== "" ? index.byNameKey.get(nameKey) : index.byBlankName.get(name.trim());
    if (found === undefined) return undefined;
    this.record(key, found.id, name);
    return found.id;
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
