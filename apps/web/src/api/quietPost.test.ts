import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { observability } from "../test/observabilityStub";
import { server } from "../test/msw/server";
import { readSource, stripTsComments } from "../test/sourceScan";
import { createQuietPost, QUIET_POST_LIMIT_MS, TELEMETRY_PATH } from "./quietPost";
import { REQUEST_ID_HEADER } from "./requestId";

const BASE = "https://api.test";
const URL_ = `${BASE}${TELEMETRY_PATH}`;
const BODY = JSON.stringify({ events: [{ name: "profile_saved" }] });

function answering(status: number) {
  const seen: Request[] = [];
  server.use(
    http.post(URL_, ({ request }) => {
      seen.push(request.clone());
      return status === 204 ? new HttpResponse(null, { status }) : HttpResponse.json({ type: "x" }, { status });
    }),
  );
  return seen;
}

const withToken = (token: string | undefined = "cached") => createQuietPost({ baseUrl: BASE, getCachedToken: () => Promise.resolve(token) });

describe("13.2 AC22 — a telemetry send is quiet", () => {
  it("posts the body as given with the bearer token, a request id and the JSON content type", async () => {
    const seen = answering(204);
    await expect(withToken()(BODY)).resolves.toEqual({ kind: "answered", status: 204 });
    expect(seen).toHaveLength(1);
    const [request] = seen;
    expect(request!.method).toBe("POST");
    expect(await request!.text()).toBe(BODY);
    expect(request!.headers.get("authorization")).toBe("Bearer cached");
    expect(request!.headers.get("content-type")).toBe("application/json");
    expect(request!.headers.get(REQUEST_ID_HEADER)).toMatch(/^[A-Za-z0-9._-]{1,128}$/);
  });

  it("passes keepalive to fetch when asked", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    try {
      await withToken()(BODY, { keepalive: true });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy.mock.calls[0]![1]).toMatchObject({ method: "POST", keepalive: true });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it.each([401, 422, 429, 503])("a %i comes back as answered, after one request and no retry", async (status) => {
    const seen = answering(status);
    await expect(withToken()(BODY)).resolves.toEqual({ kind: "answered", status });
    expect(seen).toHaveLength(1);
    expect(observability.reportError).not.toHaveBeenCalled();
  });

  it("a request with no answer in QUIET_POST_LIMIT_MS is aborted and is the network, so the sender can send again", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          signal = init?.signal ?? undefined;
          signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    try {
      let outcome: unknown = "pending";
      void withToken()(BODY).then((answer) => (outcome = answer));
      await vi.advanceTimersByTimeAsync(QUIET_POST_LIMIT_MS - 1);
      expect(outcome).toBe("pending");
      await vi.advanceTimersByTimeAsync(1);
      expect(signal?.aborted).toBe(true);
      expect(outcome).toEqual({ kind: "network" });
      expect(observability.reportError).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("an answer in time clears the limit's timer", async () => {
    vi.useFakeTimers();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    try {
      await expect(withToken()(BODY)).resolves.toEqual({ kind: "answered", status: 204 });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      fetchSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("a fetch that fails is the network", async () => {
    server.use(http.post(URL_, () => HttpResponse.error()));
    await expect(withToken()(BODY)).resolves.toEqual({ kind: "network" });
    expect(observability.reportError).not.toHaveBeenCalled();
  });

  it.each([
    ["undefined", () => Promise.resolve(undefined)],
    ["an empty string", () => Promise.resolve("")],
    ["a rejection", () => Promise.reject(new Error("login_required"))],
  ])("no cached token (%s) sends nothing", async (_label, getCachedToken) => {
    const seen = answering(204);
    await expect(createQuietPost({ baseUrl: BASE, getCachedToken })(BODY)).resolves.toEqual({ kind: "no-token" });
    expect(seen).toHaveLength(0);
    expect(observability.reportError).not.toHaveBeenCalled();
  });

  it("can't report or sign anyone out: the module's code names neither reportError nor onAuthLost", () => {
    const source = stripTsComments(readSource(import.meta.url, "./quietPost.ts"));
    expect(source).not.toMatch(/reportError/);
    expect(source).not.toMatch(/onAuthLost/);
  });
});
