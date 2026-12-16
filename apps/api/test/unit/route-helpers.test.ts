import type { FastifyReply } from "fastify";
import { describe, expect, it, vi } from "vitest";
import { IdParams, noContent } from "../../src/routes/route-helpers.js";

describe("refactor 2 PR 5 §2.3 — route helpers", () => {
  it("noContent answers 204 with no body and returns the reply", () => {
    const reply = { code: vi.fn(), send: vi.fn() };
    reply.code.mockReturnValue(reply);
    const result = noContent(reply as unknown as FastifyReply);
    expect(reply.code).toHaveBeenCalledWith(204);
    expect(reply.send).toHaveBeenCalledTimes(1);
    expect(reply.send).toHaveBeenCalledWith();
    expect(reply.code.mock.invocationCallOrder[0]).toBeLessThan(reply.send.mock.invocationCallOrder[0]!);
    expect(result).toBe(reply);
  });

  it("IdParams takes a string id and nothing else is required", () => {
    expect(IdParams.parse({ id: "abc" })).toEqual({ id: "abc" });
    expect(IdParams.safeParse({}).success).toBe(false);
    expect(IdParams.safeParse({ id: 1 }).success).toBe(false);
  });
});
