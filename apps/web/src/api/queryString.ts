/**
 * An optional query string: `""` when no parameter is set, else `?` and the set ones in insertion order, encoded by
 * `URLSearchParams` (a space is `+`). `undefined` and `null` are left out.
 */
export function queryString(params: Readonly<Record<string, string | number | undefined | null>>): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) query.set(name, String(value));
  }
  const qs = query.toString();
  return qs === "" ? "" : `?${qs}`;
}
