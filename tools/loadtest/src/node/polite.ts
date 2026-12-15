import type { Api, ApiResponse } from "./api.ts";
import { Pacer, type Clock } from "./pacer.ts";

/**
 * Spec 16 final review — the CLI's own requests (seed and cleanup, for up to 150 accounts) must stay under the API's
 * per-IP limit (600 a minute), or a 429 mid-cleanup leaves accounts dirty. One shared spacing for every wrapped
 * account, and a 429 waits for `Retry-After` (else 1 s) and retries. These requests are bookkeeping, never measured,
 * so retrying hides nothing.
 */
export interface PoliteOptions extends Clock {
  minIntervalMs: number;
  maxRetries: number;
}

export function politeApis(apis: Api[], opts: PoliteOptions): Api[] {
  const pacer = new Pacer(opts.minIntervalMs, opts);

  // The response given back is the last attempt's, its request id included (refactor 2 PR 4a).
  const polite = async (call: () => Promise<ApiResponse>): Promise<ApiResponse> => {
    for (let attempt = 0; ; attempt += 1) {
      await pacer.turn();
      const res = await call();
      if (res.status !== 429 || attempt >= opts.maxRetries) return res;
      const backoffMs = (res.retryAfterS ?? 1) * 1000;
      pacer.holdFor(backoffMs);
    }
  };

  return apis.map(
    (api): Api => ({
      get: (path) => polite(() => api.get(path)),
      post: (path, body) => polite(() => api.post(path, body)),
      patch: (path, body) => polite(() => api.patch(path, body)),
      del: (path) => polite(() => api.del(path)),
    }),
  );
}
