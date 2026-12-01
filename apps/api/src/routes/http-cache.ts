import { createHash } from "node:crypto";
import type { FastifyReply } from "fastify";

/**
 * Conditional-request helpers shared by the read routes that serve an `ETag`
 * (Spec 03.1 §6.1–6.2): the catalog, usage, reference, routines and Hevy mapping.
 */

/**
 * A strong `ETag`: `"` + the first 32 hex of `sha256(parts joined by "\n")` +
 * `"`. Where two representations could serialize to the same bytes, the first
 * part is a namespace sentinel (the delta cursor for `/v1/exercises`, so a delta
 * that serializes like an earlier full pull never shares a validator and cannot
 * produce a spurious `304`). A reference endpoint hashes its whole body, whose
 * top-level key (`muscleGroups` / `equipment`) keeps the two apart.
 */
export function strongEtag(...parts: string[]): string {
  const hash = createHash("sha256");
  parts.forEach((part, i) => {
    if (i > 0) hash.update("\n", "utf8");
    hash.update(part, "utf8");
  });
  return `"${hash.digest("hex").slice(0, 32)}"`;
}

/**
 * True when an `If-None-Match` header matches `etag` under RFC 9110 §13.1.2
 * rules: `*` matches any current representation, and comparison is **weak** —
 * a `W/` prefix on either side is ignored. That matters in practice: a
 * compressing proxy (Render's edge, a CDN) downgrades our strong `"abc"` to
 * `W/"abc"` on the way out, and the browser echoes the weak form back. A
 * byte-for-byte compare would never `304` behind such a proxy.
 */
export function ifNoneMatchHits(
  header: string | string[] | undefined,
  etag: string,
): boolean {
  if (header === undefined) return false;
  const raw = Array.isArray(header) ? header.join(",") : header;
  const opaque = stripWeak(etag);
  return raw.split(",").some((token) => {
    const t = token.trim();
    return t === "*" || stripWeak(t) === opaque;
  });
}

const stripWeak = (tag: string): string =>
  tag.startsWith("W/") ? tag.slice(2) : tag;

/**
 * The conditional-GET step every `ETag` route shares: set the `etag` header, then on an
 * `If-None-Match` hit send an empty `304` and return the reply, else return `body` for the
 * type provider to serialize. The caller computes `etag` itself, from the same parts as
 * always, so no validator's bytes depend on this helper.
 *
 * A `304` carries no body; returning the reply steps outside the type provider's 200-payload
 * narrowing to send an empty response.
 */
export function revalidated<B>(
  request: { headers: Record<string, string | string[] | undefined> },
  reply: FastifyReply,
  etag: string,
  body: B,
): B | FastifyReply {
  reply.header("etag", etag);
  if (ifNoneMatchHits(request.headers["if-none-match"], etag)) {
    reply.code(304).send();
    return reply;
  }
  return body;
}
