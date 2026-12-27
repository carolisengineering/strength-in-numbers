import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { TELEMETRY_MAX_BODY_BYTES, telemetryBatchSchema } from "@sin/core";
import { recordBatch, recordRefusedBatch } from "../telemetry/app-events.js";
import { noContent } from "./route-helpers.js";

/**
 * `POST /v1/telemetry` (Spec 13.2 §5): a signed-in batch of app events and Web Vitals readings,
 * recorded as aggregate `sin.app.*` series and nothing else. The user is read only by the rate
 * limiter. Quiet on purpose: `logLevel: "warn"` drops its request lines (they carry `user_id`, a
 * per-person timeline of app use), `IGNORED_PATHS` keeps it out of traces and HTTP metrics, and it
 * holds no in-flight slot, so it never delays a set save. A refused batch is counted as
 * `sin.app.dropped{reason="bad_batch"}`, the one trace it leaves.
 */
/** The answers that mean the batch itself was refused; a 401 or 429 says nothing about the batch. */
const REFUSED_BATCH = new Set([400, 413, 415, 422]);

/** Spec 13.2 AC4 — counts a refused batch, since this route writes no `info` line and no HTTP metric. */
async function countRefusedBatch(_request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (REFUSED_BATCH.has(reply.statusCode)) recordRefusedBatch();
}

export function registerTelemetryRoutes(app: FastifyInstance): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  r.post(
    "/telemetry",
    {
      schema: { body: telemetryBatchSchema, response: { 204: z.undefined() } },
      bodyLimit: TELEMETRY_MAX_BODY_BYTES,
      logLevel: "warn",
      onResponse: countRefusedBatch,
      config: { published: true, problems: [], writeGroup: "telemetry", skipInflight: true },
    },
    async (request, reply) => {
      recordBatch(request.body);
      return noContent(reply);
    },
  );
}
