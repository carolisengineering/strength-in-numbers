import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The test setup mocks the sender and `track` for every file (Spec 13.2 AC27); this file checks the real ones.
vi.unmock("./telemetrySender");
vi.unmock("./track");

import { TELEMETRY_MAX_BODY_BYTES } from "@sin/core";
import type { QuietOutcome } from "../api/quietPost";
import { observability } from "../test/observabilityStub";
import {
  enqueue,
  MAX_WAITING,
  resetTelemetryForTests,
  SEND_AT_ITEMS,
  SEND_INTERVAL_MS,
  startTelemetry,
  stopTelemetry,
  type SenderDeps,
  type TelemetryItem,
} from "./telemetrySender";
import { track } from "./track";

interface Sent {
  readonly body: { events?: unknown[]; vitals?: unknown[] };
  readonly bytes: number;
  readonly keepalive: boolean;
}

/** A sender's world: a post that answers from a queue (default 204), a tab's visibility and the browser's online state. */
function world() {
  const sent: Sent[] = [];
  const answers: Array<QuietOutcome | "hold"> = [];
  const held: Array<(outcome: QuietOutcome) => void> = [];
  let hidden = false;
  let online = true;
  const visibility = new Set<() => void>();
  const onlineListeners = new Set<() => void>();
  const deps: SenderDeps = {
    post: (body, options) => {
      sent.push({ body: JSON.parse(body) as Sent["body"], bytes: new TextEncoder().encode(body).length, keepalive: options?.keepalive === true });
      const answer = answers.shift() ?? { kind: "answered", status: 204 };
      if (answer === "hold") return new Promise((resolve) => held.push(resolve));
      return Promise.resolve(answer);
    },
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    isHidden: () => hidden,
    onVisibilityChange: (fn) => {
      visibility.add(fn);
      return () => visibility.delete(fn);
    },
    isOnline: () => online,
    onOnline: (fn) => {
      onlineListeners.add(fn);
      return () => onlineListeners.delete(fn);
    },
  };
  return {
    deps,
    sent,
    answer: (...next: Array<QuietOutcome | "hold">) => answers.push(...next),
    release: (outcome: QuietOutcome = { kind: "answered", status: 204 }) => held.shift()?.(outcome),
    hide: () => {
      hidden = true;
      visibility.forEach((fn) => fn());
    },
    show: () => {
      hidden = false;
      visibility.forEach((fn) => fn());
    },
    goOffline: () => {
      online = false;
    },
    goOnline: () => {
      online = true;
      onlineListeners.forEach((fn) => fn());
    },
    listeners: () => visibility.size + onlineListeners.size,
  };
}

const event = (name = "profile_saved", props?: Record<string, string | number | boolean>): TelemetryItem =>
  props === undefined ? { kind: "event", name } : { kind: "event", name, props };
const names = (s: Sent) => (s.body.events ?? []).map((e) => (e as { name: string }).name);
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  resetTelemetryForTests();
});
afterEach(() => {
  stopTelemetry();
  vi.useRealTimers();
});

describe("13.2 AC19 — track batches", () => {
  it("a track call after the sender starts is in the next body", async () => {
    const w = world();
    startTelemetry(w.deps);
    track("set_logged", { modality: "weight_reps" });
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS);
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]!.body).toEqual({ events: [{ name: "set_logged", props: { modality: "weight_reps" } }] });
  });

  it("an event with no props, or empty props, is sent with none", async () => {
    const w = world();
    startTelemetry(w.deps);
    track("profile_saved");
    track("workout_finish_elsewhere", {});
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS);
    expect(w.sent[0]!.body).toEqual({ events: [{ name: "profile_saved" }, { name: "workout_finish_elsewhere" }] });
  });

  it("never throws and never logs, even when its props can't be read", async () => {
    const w = world();
    startTelemetry(w.deps);
    const hostile = Object.defineProperty({}, "modality", {
      enumerable: true,
      get() {
        throw new Error("no");
      },
    }) as Record<string, string>;
    expect(() => track("set_logged", hostile)).not.toThrow();
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS);
    expect(w.sent).toEqual([]);
    expect(observability.reportError).not.toHaveBeenCalled();
  });
});

describe("13.2 AC20 — when it sends", () => {
  it("one item waits for the 30 s tick", async () => {
    const w = world();
    startTelemetry(w.deps);
    enqueue(event());
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS - 1);
    expect(w.sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(w.sent).toHaveLength(1);
  });

  it("50 items go at once, all 50", async () => {
    const w = world();
    startTelemetry(w.deps);
    for (let i = 0; i < 50; i += 1) enqueue(event());
    await settle();
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]!.body.events).toHaveLength(50);
  });

  it("at most 100 wait; past that the oldest are dropped", async () => {
    const w = world();
    startTelemetry(w.deps);
    w.answer("hold");
    for (let i = 0; i < 50; i += 1) enqueue(event("profile_saved"));
    await settle();
    // The first 50 are in flight; 120 more arrive while it is held.
    for (let i = 0; i < 20; i += 1) enqueue(event("catalog_reset", { reason: "corrupt" }));
    for (let i = 0; i < 100; i += 1) enqueue(event("set_edited", { modality: "weight_reps" }));
    w.release();
    await settle();
    const later = w.sent.slice(1).flatMap(names);
    expect(later).toHaveLength(100);
    expect(later.every((n) => n === "set_edited")).toBe(true);
  });

  it("going hidden sends once with keepalive, and no timer runs while hidden", async () => {
    const w = world();
    startTelemetry(w.deps);
    enqueue(event());
    w.hide();
    await settle();
    expect(w.sent).toEqual([expect.objectContaining({ keepalive: true })]);
    enqueue(event());
    await vi.advanceTimersByTimeAsync(2 * SEND_INTERVAL_MS);
    expect(w.sent).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    w.show();
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS);
    expect(w.sent).toHaveLength(2);
    expect(w.sent[1]!.keepalive).toBe(false);
  });

  it("only one request is in flight", async () => {
    const w = world();
    startTelemetry(w.deps);
    w.answer("hold");
    for (let i = 0; i < 50; i += 1) enqueue(event());
    await settle();
    for (let i = 0; i < 50; i += 1) enqueue(event());
    w.hide();
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS);
    expect(w.sent).toHaveLength(1);
    w.release();
    await settle();
    expect(w.sent).toHaveLength(2);
  });

  it("an empty batch sets no timer", async () => {
    const w = world();
    startTelemetry(w.deps);
    expect(vi.getTimerCount()).toBe(0);
    enqueue(event());
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS);
    expect(w.sent).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("Review focus 4: 50 items over 16 KB go in more than one request, each within the limit", async () => {
    const w = world();
    startTelemetry(w.deps);
    const props = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${"abcdefghijkl"[i]}`, "x".repeat(64)]));
    for (let i = 0; i < 50; i += 1) enqueue(event("profile_saved", props));
    await settle();
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS * 6);
    expect(w.sent.length).toBeGreaterThan(1);
    expect(w.sent.every((s) => s.bytes <= TELEMETRY_MAX_BODY_BYTES)).toBe(true);
    expect(w.sent.flatMap(names)).toHaveLength(50);
  });

  it("vitals go in their own array, in order", async () => {
    const w = world();
    startTelemetry(w.deps);
    enqueue({ kind: "vital", vital: "LCP", value: 2400, form: "phone" });
    enqueue(event());
    enqueue({ kind: "vital", vital: "CLS", value: 0.08, form: "desktop" });
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS);
    expect(w.sent[0]!.body).toEqual({
      events: [{ name: "profile_saved" }],
      vitals: [
        { vital: "LCP", value: 2400, form: "phone" },
        { vital: "CLS", value: 0.08, form: "desktop" },
      ],
    });
  });
});

describe("13.2 AC21 — failures keep or drop, quietly", () => {
  it.each<[string, QuietOutcome]>([
    ["a 503", { kind: "answered", status: 503 }],
    ["a 429", { kind: "answered", status: 429 }],
    ["the network", { kind: "network" }],
    ["a 401", { kind: "answered", status: 401 }],
    ["no token", { kind: "no-token" }],
  ])("%s keeps the items for the next 30 s tick, not sooner", async (_label, outcome) => {
    const w = world();
    startTelemetry(w.deps);
    w.answer(outcome);
    enqueue(event("set_edited", { modality: "weight_reps" }));
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS);
    expect(w.sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS - 1);
    expect(w.sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(w.sent.map(names)).toEqual([["set_edited"], ["set_edited"]]);
    expect(observability.reportError).not.toHaveBeenCalled();
  });

  it("code review: with 50 kept after a 503, a new event waits for the tick instead of sending at once", async () => {
    const w = world();
    startTelemetry(w.deps);
    w.answer({ kind: "answered", status: 503 }, { kind: "answered", status: 503 });
    for (let i = 0; i < SEND_AT_ITEMS; i += 1) enqueue(event());
    await vi.advanceTimersByTimeAsync(0);
    expect(w.sent).toHaveLength(1);
    enqueue(event());
    enqueue(event());
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS - 1);
    expect(w.sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(w.sent).toHaveLength(2);
    // Still failing: the next event waits again.
    enqueue(event());
    await vi.advanceTimersByTimeAsync(0);
    expect(w.sent).toHaveLength(2);
  });

  it("code review: once a send lands again, 50 waiting sends at once as before", async () => {
    const w = world();
    startTelemetry(w.deps);
    w.answer({ kind: "answered", status: 503 });
    for (let i = 0; i < SEND_AT_ITEMS; i += 1) enqueue(event());
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS);
    expect(w.sent).toHaveLength(2);
    for (let i = 0; i < SEND_AT_ITEMS; i += 1) enqueue(event());
    await vi.advanceTimersByTimeAsync(0);
    expect(w.sent).toHaveLength(3);
  });

  it.each([422, 413, 400, 403, 415])("a %i drops that request's items", async (status) => {
    const w = world();
    startTelemetry(w.deps);
    w.answer({ kind: "answered", status });
    enqueue(event());
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS);
    enqueue(event("set_edited", { modality: "weight_reps" }));
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS);
    expect(w.sent.map(names)).toEqual([["profile_saved"], ["set_edited"]]);
  });

  it("a 404 stops sending for the page's life", async () => {
    const w = world();
    startTelemetry(w.deps);
    w.answer({ kind: "answered", status: 404 });
    enqueue(event());
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS);
    for (let i = 0; i < 60; i += 1) enqueue(event());
    w.hide();
    await vi.advanceTimersByTimeAsync(4 * SEND_INTERVAL_MS);
    expect(w.sent).toHaveLength(1);
    // A new sign-in in the same page doesn't turn it back on.
    stopTelemetry();
    startTelemetry(w.deps);
    enqueue(event());
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS);
    expect(w.sent).toHaveLength(1);
  });

  it("offline sends nothing until online, then at the next tick", async () => {
    const w = world();
    startTelemetry(w.deps);
    w.goOffline();
    enqueue(event());
    await vi.advanceTimersByTimeAsync(3 * SEND_INTERVAL_MS);
    w.hide();
    w.show();
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS);
    expect(w.sent).toHaveLength(0);
    w.goOnline();
    await settle();
    expect(w.sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS);
    expect(w.sent).toHaveLength(1);
  });

  it("Review focus 2: an item the API would refuse is dropped alone, and its neighbors are sent", async () => {
    const w = world();
    startTelemetry(w.deps);
    enqueue(event("set_logged", { msToLog: Number.NaN }));
    enqueue(event("set_logged", { modality: "x".repeat(65) }));
    enqueue(event("set_logged", Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`k${"abcdefghijklm"[i]}`, 1]))));
    enqueue(event("Bad-Name"));
    enqueue({ kind: "vital", vital: "LCP", value: -1, form: "phone" });
    enqueue(event("profile_saved"));
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS);
    expect(w.sent.map((s) => s.body)).toEqual([{ events: [{ name: "profile_saved" }] }]);
  });
});

describe("13.2 AC23 — signed-in only", () => {
  it("with no sender started, an item goes nowhere, ever", async () => {
    const w = world();
    enqueue(event());
    track("profile_saved");
    startTelemetry(w.deps);
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS);
    expect(w.sent).toHaveLength(0);
  });

  it("stopping empties the batch without sending, even when the page hides next", async () => {
    const w = world();
    startTelemetry(w.deps);
    enqueue(event());
    stopTelemetry();
    w.hide();
    await vi.advanceTimersByTimeAsync(2 * SEND_INTERVAL_MS);
    expect(w.sent).toHaveLength(0);
    expect(w.listeners()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a request in flight at the stop changes nothing when it fails", async () => {
    const w = world();
    startTelemetry(w.deps);
    w.answer("hold");
    for (let i = 0; i < 50; i += 1) enqueue(event());
    await settle();
    stopTelemetry();
    w.release({ kind: "answered", status: 503 });
    await vi.advanceTimersByTimeAsync(2 * SEND_INTERVAL_MS);
    expect(w.sent).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a second start replaces the first", async () => {
    const a = world();
    const b = world();
    startTelemetry(a.deps);
    startTelemetry(b.deps);
    enqueue(event());
    await vi.advanceTimersByTimeAsync(SEND_INTERVAL_MS);
    expect(a.sent).toHaveLength(0);
    expect(b.sent).toHaveLength(1);
    expect(a.listeners()).toBe(0);
  });
});

it("MAX_WAITING is the spec's 100", () => {
  expect(MAX_WAITING).toBe(100);
});
