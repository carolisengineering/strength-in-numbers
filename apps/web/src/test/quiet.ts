import type { QueryClient } from "@tanstack/react-query";
import { act } from "@testing-library/react";

import { openRequests, watchedClients } from "./busy";

/** Past this, whatever is still busy is not going to stop by itself. */
export const QUIET_CEILING_MS = 2000;

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const listed = (items: readonly string[]) => (items.length === 0 ? "" : ` (${items.join(", ")})`);

/**
 * Resolves when the app has nothing left to do: no request waiting for an answer, no query fetching, no mutation
 * running and React flushed, for two turns of the event loop in a row (work often starts one turn after the last of it
 * ended). Use it before checking that something did **not** happen: a short sleep passes when the thing is only late.
 *
 * It rejects at the ceiling, naming what is still busy. So a test that holds a request open on purpose waits on its own
 * promise instead.
 *
 * Limits: it can't see a timer the app has set (the draft debounce, the outbox's backoff), so a test of one fakes timers
 * and advances past the named delay. It watches the clients `makeTestQueryClient` made; pass `queryClient` for another.
 */
export async function quiet({ queryClient, ceilingMs = QUIET_CEILING_MS }: { queryClient?: QueryClient; ceilingMs?: number } = {}): Promise<void> {
  // Not `vi.isFakeTimers()`: that is also true when only `Date` is faked, and then real turns still pass.
  if (Object.hasOwn(setTimeout, "clock")) throw new Error("quiet(): setTimeout is faked (fake timers); advance the timers instead");
  const clients = new Set([...watchedClients(), ...(queryClient ? [queryClient] : [])]);
  const sum = (of: (client: QueryClient) => number) => [...clients].reduce((n, client) => n + of(client), 0);
  const started = performance.now();
  for (let idleTurns = 0; idleTurns < 2; ) {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    const requests = openRequests();
    const fetching = sum((client) => client.isFetching());
    const mutating = sum((client) => client.isMutating());
    if (requests.length + fetching + mutating === 0) {
      idleTurns += 1;
      continue;
    }
    idleTurns = 0;
    if (performance.now() - started > ceilingMs) {
      const keys = [...clients].flatMap((client) => client.getQueryCache().findAll({ fetchStatus: "fetching" }).map((q) => JSON.stringify(q.queryKey)));
      throw new Error(
        `quiet(): still busy after ${ceilingMs} ms: ${count(requests.length, "request", "requests")} in flight${listed(requests)}, ` +
          `${count(fetching, "query", "queries")} fetching${listed(keys)}, ${count(mutating, "mutation", "mutations")} running`,
      );
    }
  }
}
