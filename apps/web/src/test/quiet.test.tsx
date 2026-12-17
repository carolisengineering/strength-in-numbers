import { QueryClient } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { delay, http, HttpResponse } from "msw";
import { useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { openRequests, resetBusy } from "./busy";
import { API_BASE_URL, makeTestQueryClient } from "./env";
import { server } from "./msw/server";
import { quiet } from "./quiet";
import { createWorkoutFake } from "./workoutFake";
import { deferred } from "./workoutHarness";

const URL_A = `${API_BASE_URL}/v1/probe`;
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => vi.useRealTimers());

describe("refactor 2 PR 8b — quiet()", () => {
  it("resolves when nothing is busy", async () => {
    await expect(quiet()).resolves.toBeUndefined();
  });

  it("waits for a request, however it is served, and for what the app does with the answer", async () => {
    server.use(
      http.get(URL_A, async () => {
        await turn();
        await turn();
        return HttpResponse.json({ n: 1 });
      }),
    );
    const seen: unknown[] = [];
    void fetch(URL_A).then(async (r) => seen.push(await r.json()));
    await quiet();
    expect(seen).toEqual([{ n: 1 }]);
  });

  it("waits through a chain of requests, each sent only when the last one's body is read", async () => {
    server.use(http.get(URL_A, () => HttpResponse.json({ ok: true })));
    let done = 0;
    void (async () => {
      for (let i = 0; i < 25; i += 1) {
        await (await fetch(URL_A)).json();
        done += 1;
      }
    })();
    await quiet();
    expect(done).toBe(25);
  });

  it("waits while a query is fetching or a mutation is running", async () => {
    const queryClient = makeTestQueryClient();
    const query = deferred<string>();
    const mutation = deferred<string>();
    void queryClient.fetchQuery({ queryKey: ["a"], queryFn: () => query.promise });
    void queryClient.getMutationCache().build(queryClient, { mutationFn: () => mutation.promise }).execute(undefined);
    let resolved = false;
    const waiting = quiet().then(() => (resolved = true));
    for (let i = 0; i < 5; i += 1) await turn();
    expect(resolved).toBe(false);
    query.resolve("x");
    for (let i = 0; i < 5; i += 1) await turn();
    expect(resolved).toBe(false);
    mutation.resolve("y");
    await waiting;
    expect(resolved).toBe(true);
  });

  it("Review focus 2: work that starts one turn after everything looked idle is waited for", async () => {
    server.use(http.get(URL_A, () => HttpResponse.json({ ok: true })));
    function Late() {
      const [text, setText] = useState("waiting");
      useEffect(() => {
        // The first idle turn passes between the two timers.
        setTimeout(() => setTimeout(() => void fetch(URL_A).then(() => setText("done")), 0), 0);
      }, []);
      return <p>{text}</p>;
    }
    render(<Late />);
    await quiet();
    expect(screen.getByText("done")).toBeInTheDocument();
  });

  it("Review focus 1: a request that never answers rejects at the ceiling, naming what is in flight", async () => {
    server.use(http.get(URL_A, () => delay("infinite")));
    void fetch(URL_A).catch(() => {});
    await expect(quiet({ ceilingMs: 50 })).rejects.toThrow(/still busy after 50 ms: 1 request in flight \(GET .*\/v1\/probe\)/);
  });

  it("Review focus 1: a query and a mutation that never settle are counted too", async () => {
    const queryClient = makeTestQueryClient();
    void queryClient.fetchQuery({ queryKey: ["a"], queryFn: () => new Promise(() => {}) });
    void queryClient.getMutationCache().build(queryClient, { mutationFn: () => new Promise(() => {}) }).execute(undefined);
    await expect(quiet({ ceilingMs: 50 })).rejects.toThrow(/0 requests in flight, 1 query fetching \(\["a"\]\), 1 mutation running/);
  });

  it("Review focus 3: with setTimeout faked it rejects at once; with only Date faked it works", async () => {
    vi.useFakeTimers();
    await expect(quiet()).rejects.toThrow(/fake timers/);
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date"] });
    await expect(quiet()).resolves.toBeUndefined();
  });

  it("Review focus 5: a client passed in is watched even if the test built it itself", async () => {
    const queryClient = new QueryClient();
    const query = deferred<string>();
    void queryClient.fetchQuery({ queryKey: ["own"], queryFn: () => query.promise });
    await expect(quiet()).resolves.toBeUndefined(); // it can't see this one
    await expect(quiet({ queryClient, ceilingMs: 50 })).rejects.toThrow(/1 query fetching/);
    query.resolve("x");
    await expect(quiet({ queryClient })).resolves.toBeUndefined();
  });
});

describe("refactor 2 PR 8b — what counts as a request in flight", () => {
  const ACTIVE = `${API_BASE_URL}/v1/workouts/active`;

  it("none at rest, one until the fake answers, none after", async () => {
    const gate = deferred<void>();
    const fake = createWorkoutFake();
    server.use(http.get(URL_A, () => gate.promise.then(() => HttpResponse.json({}))), ...fake.handlers);
    expect(openRequests()).toEqual([]);
    const held = fetch(URL_A);
    expect(openRequests()).toEqual([`GET ${URL_A}`]);
    await fetch(ACTIVE);
    expect(openRequests()).toEqual([`GET ${URL_A}`]);
    gate.resolve();
    await held;
    expect(openRequests()).toEqual([]);
  });

  it.each([
    ["failNext", (fake: ReturnType<typeof createWorkoutFake>) => fake.failNext({ method: "GET", path: /active/ }, () => new HttpResponse(null, { status: 503 }))],
    ["setOffline", (fake: ReturnType<typeof createWorkoutFake>) => fake.setOffline(true)],
    ["loseNextResponse", (fake: ReturnType<typeof createWorkoutFake>) => fake.loseNextResponse({ method: "GET", path: /active/ })],
  ])("%s: counted until it settles", async (_how, arrange) => {
    const fake = createWorkoutFake();
    server.use(...fake.handlers);
    arrange(fake);
    const request = fetch(ACTIVE).catch(() => null);
    expect(openRequests()).toHaveLength(1);
    await request;
    expect(openRequests()).toEqual([]);
  });

  it("a request the app aborted isn't counted, though the server still holds it", async () => {
    server.use(http.get(URL_A, () => delay("infinite")));
    const controller = new AbortController();
    const request = fetch(URL_A, { signal: controller.signal }).catch(() => null);
    expect(openRequests()).toHaveLength(1);
    controller.abort();
    await request;
    expect(openRequests()).toEqual([]);
  });

  it("a request left open by one test isn't counted in the next", () => {
    server.use(http.get(URL_A, () => delay("infinite")));
    void fetch(URL_A).catch(() => {});
    expect(openRequests()).toHaveLength(1);
    resetBusy(); // what setup does after every test
    expect(openRequests()).toEqual([]);
  });
});
