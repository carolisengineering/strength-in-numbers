import type { QueryClient } from "@tanstack/react-query";

/**
 * What the app still has to do in this test, for `quiet()`: the requests it is waiting for, and the query clients to
 * watch. `test/setup.ts` installs the request count and clears both after every test. This module imports nothing at
 * run time, so setup can load it before a file's own mocks (minor 959).
 */
let open = new Set<{ label: string }>();
let clients = new Set<QueryClient>();

/**
 * Counts every `fetch` from the call until the app has its answer, whichever fake serves it. Call it after
 * `server.listen()`, which puts MSW's own `fetch` in place. An aborted request stops counting at once, even if its
 * handler never answers. A test that stubs `fetch` itself isn't counted.
 */
export function countRequests(): void {
  const send = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const mine = open; // a request that outlives its test closes in that test's set, not the next one's
    const request = {
      label: `${init?.method ?? (input instanceof Request ? input.method : "GET")} ${input instanceof Request ? input.url : String(input)}`,
    };
    mine.add(request);
    try {
      return await send(input, init);
    } finally {
      mine.delete(request);
    }
  };
}

/** The requests the app is waiting for, as `METHOD url`, oldest first. */
export const openRequests = (): string[] => [...open].map((r) => r.label);

/** Has `quiet()` watch `client` for the rest of the test. */
export function watchClient(client: QueryClient): QueryClient {
  clients.add(client);
  return client;
}

export const watchedClients = (): QueryClient[] => [...clients];

export function resetBusy(): void {
  open = new Set();
  clients = new Set();
}
