import { normalizeExerciseName, type Exercise } from "@sin/core";

/**
 * One catalog's lookups, built together from the same rows (minors 193, 219, 281): the routine import's cards and
 * save and the Hevy pairing's cards and save each build it once per list of visible rows. It lives in the neutral
 * `catalog/` folder because `hevy/` may not import `routines/` (refactor PR 9).
 */
export interface CatalogNameIndex {
  /** Every row, by id, in row order. */
  readonly byId: ReadonlyMap<string, Exercise>;
  /** The first row per normalized name. A name with no letter or digit normalizes to "" and names nothing. */
  readonly byNameKey: ReadonlyMap<string, Exercise>;
  /**
   * Rows whose name has no letter or digit, by exact trimmed name, every row in row order (#444): a retry finds its own
   * lost create among them; card matching never uses it.
   */
  readonly byBlankName: ReadonlyMap<string, readonly Exercise[]>;
}

/** Callers pass the rows already filtered for visibility. */
export function catalogNameIndex(rows: readonly Exercise[]): CatalogNameIndex {
  const byId = new Map<string, Exercise>();
  const byNameKey = new Map<string, Exercise>();
  const byBlankName = new Map<string, Exercise[]>();
  for (const row of rows) {
    byId.set(row.id, row);
    const key = normalizeExerciseName(row.name);
    if (key !== "") {
      if (!byNameKey.has(key)) byNameKey.set(key, row);
    } else {
      const exact = row.name.trim();
      const same = byBlankName.get(exact);
      if (same) same.push(row);
      else byBlankName.set(exact, [row]);
    }
  }
  return { byId, byNameKey, byBlankName };
}
