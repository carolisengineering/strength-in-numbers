import type { FastifyReply } from "fastify";
import { z } from "zod";

/**
 * Refactor 2 PR 5 §2.3: pieces the `/v1` routes wrote out the same way.
 *
 * `IdParams` is a route's `{ id }` path parameter. It carries no `.meta({ id })`, so `openapi.json` keeps it inline in
 * each route, as the separate copies were.
 */
export const IdParams = z.object({ id: z.string() });

/** A `204`: no body. Returns the reply, so a handler can `return noContent(reply)`. */
export function noContent<R extends FastifyReply>(reply: R): R {
  reply.code(204).send();
  return reply;
}
