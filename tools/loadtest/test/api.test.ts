import { describe, expect, it } from "vitest";
import { apiFor, unexpected, type ApiResponse } from "../src/node/api.ts";

/** A fetch that records the request id it was sent and answers with the given body text and status. */
function recordingFetch(status = 200, text = "{}") {
  const sent: string[] = [];
  const fetchFn = (async (_url: string, init: { headers: Record<string, string> }) => {
    sent.push(init.headers["x-request-id"]!);
    return new Response(text.length > 0 ? text : null, { status });
  }) as unknown as typeof fetch;
  return { sent, fetchFn };
}

const reply = (status: number, body: unknown): ApiResponse => ({ status, body, requestId: "loadtest-abc" });

describe("refactor 2 PR 4a §2.1 — a failed request names its request id and problem type", () => {
  it.each(["get", "post", "patch", "del"] as const)("apiFor's %s returns the request id it sent", async (method) => {
    const { sent, fetchFn } = recordingFetch();
    const api = apiFor("http://api.test", "t", fetchFn);
    const res = method === "post" || method === "patch" ? await api[method]("/v1/x", {}) : await api[method]("/v1/x");
    expect(sent).toHaveLength(1);
    expect(res.requestId).toBe(sent[0]);
    expect(res.requestId).toMatch(/^loadtest-/);
  });

  it("each request mints a fresh id", async () => {
    const { sent, fetchFn } = recordingFetch();
    const api = apiFor("http://api.test", "t", fetchFn);
    const first = await api.get("/v1/x");
    const second = await api.get("/v1/x");
    expect(first.requestId).not.toBe(second.requestId);
    expect(sent).toEqual([first.requestId, second.requestId]);
  });

  it("names the status, the problem type's last segment and the request id, never title or detail", () => {
    const body = { type: "https://strengthinnumbers.app/problems/internal-error", title: "T", detail: "D" };
    expect(unexpected("GET", "/v1/routines", reply(500, body)).message).toBe("GET /v1/routines answered 500 (internal-error, request loadtest-abc)");
  });

  it("Review focus 1: a body that is not JSON (a proxy's HTML 502) gives no type and none of the body", () => {
    expect(unexpected("GET", "/v1/routines", reply(502, "<html>502 Bad Gateway</html>")).message).toBe(
      "GET /v1/routines answered 502 (request loadtest-abc)",
    );
  });

  it.each([
    ["a long type on another host", { type: `https://evil.example/${"a".repeat(500)}` }],
    ["about:blank", { type: "about:blank" }],
    ["a number", { type: 42 }],
    ["a type with capitals or spaces", { type: "https://x/problems/Not Found" }],
    ["a null body", null],
    ["no body", undefined],
  ])("Review focus 2: %s gives no type", (_name, body) => {
    expect(unexpected("DELETE", "/v1/workouts/{id}", reply(500, body)).message).toBe("DELETE /v1/workouts/{id} answered 500 (request loadtest-abc)");
  });
});
