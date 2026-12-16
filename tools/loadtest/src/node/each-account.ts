import type { Api } from "./api.ts";
import { messageOf } from "./message-of.ts";

/**
 * Refactor 2 PR 4a §2.2 — run `fn` for each account, one at a time and in order, and name the account that failed:
 * a rejection is rethrown as `account #<n>: <message>`. By number only, as everywhere else in the tool. Seeding (a
 * run's and the `seed` command's) and cleanup share it.
 */
export async function eachAccount<T>(apis: readonly Api[], fn: (api: Api, i: number) => Promise<T>): Promise<T[]> {
  const results: T[] = [];
  for (const [i, api] of apis.entries()) {
    try {
      results.push(await fn(api, i));
    } catch (err) {
      throw new Error(`account #${i + 1}: ${messageOf(err)}`);
    }
  }
  return results;
}
