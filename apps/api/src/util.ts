/** Small helpers the API used to write in place (refactor PR 1). None touches a SQL statement's text. */

/** The `error_class` log field: the thrown value's class name, or its `typeof` when it has none. */
export function errorClass(err: unknown): string {
  return (err as Error)?.constructor?.name ?? typeof err;
}

/** A `Date`'s UTC calendar day as `YYYY-MM-DD` (a `date` column reads back as UTC midnight). */
export function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Rows grouped by `key`, keys in first-seen order and rows in input order within a key. */
export function groupBy<T>(rows: Iterable<T>, key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = out.get(k);
    if (list) list.push(row);
    else out.set(k, [row]);
  }
  return out;
}
