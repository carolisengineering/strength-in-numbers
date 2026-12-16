import { describe, expect, it, vi } from "vitest";
import type { Api } from "../src/node/api.ts";
import type { RunCommand } from "../src/node/args.ts";
import { runLoad, type RunDeps, type StopSignal } from "../src/node/run.ts";

/** Refactor 2 PR 4b: how runLoad wires its StopController, where test/run.test.ts (kept unedited) fires no signal. */
function deps(overrides: Partial<RunDeps> = {}) {
  const lines: string[] = [];
  let stop: ((signal: StopSignal) => void) | undefined;
  const api: Api = {
    get: async (path) =>
      path === "/v1/routines"
        ? { status: 200, body: { routines: [{ id: "0190f6c2-2222-7000-8000-000000000001", name: "Load test — strength session" }] }, requestId: "r-1" }
        : { status: 200, body: { commit: "abc123" }, requestId: "r-1" },
    post: async () => ({ status: 201, body: {}, requestId: "r-1" }),
    patch: async () => ({ status: 200, body: {}, requestId: "r-1" }),
    del: async () => ({ status: 204, body: undefined, requestId: "r-1" }),
  };
  const d: RunDeps = {
    spawnK6: vi.fn(() => ({ exited: Promise.resolve({ code: 0, signal: null }), kill: vi.fn() })),
    checkK6: vi.fn(async () => true),
    tokens: vi.fn(async (ids: string[]) => ids.map(() => "token")),
    apisFor: vi.fn((_baseUrl: string, tokens: string[]) => tokens.map(() => api)),
    cleanupAll: vi.fn(async () => ({ removed: 0 })),
    writeResult: vi.fn(),
    readSummary: vi.fn(() => undefined),
    latestGymResult: vi.fn(() => undefined),
    commit: vi.fn(async () => "abc123"),
    onStop: vi.fn((handler: (signal: StopSignal) => void) => {
      stop = handler;
      return () => {
        stop = undefined;
      };
    }),
    now: () => new Date("2026-12-15T12:00:00.000Z"),
    log: (line: string) => void lines.push(line),
    prodBaseUrl: () => "https://si-api-1.us-central1.run.app",
    remoteWrite: vi.fn(() => ({ url: "http://localhost:9090/api/v1/write" })),
    openAnnotation: vi.fn(async () => 42),
    closeAnnotation: vi.fn(async () => {}),
    ...overrides,
  };
  return { d, lines, fire: (signal: StopSignal) => stop?.(signal) };
}

const gym: RunCommand = {
  cmd: "run",
  type: "gym",
  target: "local",
  dryRun: false,
  push: 1,
  allowUnpassedPush: false,
  metricsOutput: false,
  lifters: 2,
  steps: [1, 2],
  holdScale: 0.05,
};

describe("refactor 2 PR 4b — runLoad's StopController wiring", () => {
  it("review focus 5: k6 can't start, so a signal during cleanup only says to wait", async () => {
    let fire: (signal: StopSignal) => void = () => {};
    const run = deps({
      spawnK6: vi.fn(() => {
        throw new Error("spawn k6 ENOENT");
      }),
      cleanupAll: vi.fn(async () => {
        fire("SIGINT");
        fire("SIGTERM");
        return { removed: 0 };
      }),
    });
    fire = run.fire;
    await expect(runLoad(gym, run.d)).rejects.toThrow("spawn k6 ENOENT");
    expect(run.lines.filter((l) => l.startsWith("stopping") || l.startsWith("cleanup is running"))).toEqual([
      "cleanup is running and finishes on its own; wait for the result",
    ]);
  });
});
