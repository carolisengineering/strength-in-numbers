import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { revalidated, strongEtag } from "../../src/routes/http-cache.js";

/**
 * Refactor PR 1 — `revalidated`, the one conditional-GET step the six ETag routes share
 * (Spec 03.1 §6.1 step 4). A hit answers an empty `304` that still carries the `etag`; a miss
 * hands the body back for the type provider to serialize.
 */
describe("revalidated — the shared conditional-GET step", () => {
  const strong = strongEtag("t", "x");
  const weak = 'W/"abc"';
  const app = Fastify();

  beforeAll(async () => {
    app.get("/strong", async (request, reply) => revalidated(request, reply, strong, { a: 1 }));
    app.get("/weak", async (request, reply) => revalidated(request, reply, weak, { a: 1 }));
    await app.ready();
  });
  afterAll(() => app.close());

  for (const [path, etag] of [["/strong", strong], ["/weak", weak]] as const) {
    describe(path, () => {
      it("answers 200 with the body and the etag when no If-None-Match is sent", async () => {
        const res = await app.inject({ method: "GET", url: path });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ a: 1 });
        expect(res.headers.etag).toBe(etag);
      });

      it("answers an empty 304 that keeps the etag on a matching If-None-Match", async () => {
        const res = await app.inject({ method: "GET", url: path, headers: { "if-none-match": etag } });
        expect(res.statusCode).toBe(304);
        expect(res.body).toBe("");
        expect(res.headers.etag).toBe(etag);
      });

      it("answers 304 on If-None-Match: *", async () => {
        const res = await app.inject({ method: "GET", url: path, headers: { "if-none-match": "*" } });
        expect(res.statusCode).toBe(304);
        expect(res.body).toBe("");
        expect(res.headers.etag).toBe(etag);
      });

      it("answers 200 with the body on a non-matching If-None-Match", async () => {
        const res = await app.inject({ method: "GET", url: path, headers: { "if-none-match": '"other"' } });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ a: 1 });
        expect(res.headers.etag).toBe(etag);
      });
    });
  }
});
