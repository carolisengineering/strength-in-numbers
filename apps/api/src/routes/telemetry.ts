import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { TELEMETRY_MAX_BODY_BYTES, telemetryBatchSchema } from "@sin/core";
import { recordBatch } from "../telemetry/app-events.js";
import { noContent } from "./route-helpers.js";

/**
 * `POST /v1/telemetry` (Spec 13.2 §5): a signed-in batch of app events and Web Vitals readings,
 * recorded as aggregate `sin.app.*` series and nothing else. The user is read only by the rate
 * limiter. Quiet on purpose: `logLevel: "warn"` drops its request lines (they carry `user_id`, a
 * per-person timeline of app use), `IGNORED_PATHS` keeps it out of traces and HTTP metrics, and it
 * holds no in-flight slot, so it never delays a set save.
 */
export function registerTelemetryRoutes(app: FastifyInstance): void {
  const r = app.withTypeProvider<ZodTypeProvider>();
  r.post(
    "/telemetry",
    {
      schema: { body: telemetryBatchSchema, response: { 204: z.undefined() } },
      bodyLimit: TELEMETRY_MAX_BODY_BYTES,
      logLevel: "warn",
      config: { published: true, problems: [], writeGroup: "telemetry", skipInflight: true },
    },
    async (request, reply) => {
      recordBatch(request.body);
      return noContent(reply);
    },
  );
}
