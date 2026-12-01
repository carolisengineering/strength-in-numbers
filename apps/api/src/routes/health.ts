import type { FastifyInstance } from "fastify";
import { AppError } from "../errors/app-error.js";
import { problemResponse } from "../errors/problem.js";

/**
 * Health endpoints (Spec 01 §5).
 *
 * `/healthz` — liveness, no auth, no DB, the Render platform check target; reports the
 *              commit it was built from (Spec 15 AC11).
 * `/readyz`  — readiness, no auth, runs the injected check but caches the
 *              result for `readinessTtlMs` (default 3 s) so an unauthenticated
 *              caller cannot amplify load onto Postgres. Deploy-gated by the CI
 *              post-deploy smoke, not the platform.
 */

class NotReadyError extends AppError {
  static override readonly problem = { status: 503, slug: "not-ready", title: "Not ready" } as const;
  readonly publicDetail = "The service is not ready to accept requests.";
}

export interface HealthDeps {
  /** Spec 15 AC11: the commit this build reports (40 hex, or "dev"). */
  commit: string;
  /** Resolves when ready; throws/rejects when not (e.g. `SELECT 1` failed). */
  checkReadiness: () => Promise<void>;
  readinessTtlMs?: number;
}

interface ReadinessResult {
  at: number;
  ok: boolean;
  error?: unknown;
}

export function registerHealthRoutes(
  app: FastifyInstance,
  deps: HealthDeps,
): void {
  const ttlMs = deps.readinessTtlMs ?? 3_000;
  let cache: ReadinessResult | null = null;
  let inFlight: Promise<ReadinessResult> | null = null;

  // Serve a cached result within the TTL; otherwise run the probe once and let
  // every concurrent caller await that single in-flight run (not one SELECT 1
  // per request).
  const probeReadiness = (): Promise<ReadinessResult> => {
    if (cache !== null && Date.now() - cache.at < ttlMs) {
      return Promise.resolve(cache);
    }
    inFlight ??= (async (): Promise<ReadinessResult> => {
      const at = Date.now();
      try {
        await deps.checkReadiness();
        return { at, ok: true };
      } catch (error) {
        return { at, ok: false, error };
      }
    })().then((result) => {
      cache = result;
      inFlight = null;
      return result;
    });
    return inFlight;
  };

  // `hide: true` — health probes are infra with no response schema, so they opt
  // out of the egress-allowlist check (Spec 03.0 §6.5). Not `published`, so
  // they stay out of the OpenAPI document (#10).
  // `skipRateLimit` — Render's health checks must never be limited (Spec 05.2 AC6).
  app.get("/healthz", { schema: { hide: true }, config: { skipRateLimit: true } }, async () => ({
    status: "ok" as const,
    commit: deps.commit,
  }));

  app.get("/readyz", { schema: { hide: true }, config: { skipRateLimit: true } }, async (request, reply) => {
    const result = await probeReadiness();
    if (result.ok) {
      return { status: "ready" as const };
    }
    request.log.warn({ err: result.error }, "readiness check failed");
    return problemResponse(reply, new NotReadyError("readiness check failed"));
  });
}
