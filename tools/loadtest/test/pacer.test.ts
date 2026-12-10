import { afterEach, describe, expect, it, vi } from "vitest";
import { Pacer, type Clock } from "../src/node/pacer.ts";

/** A clock whose time moves only when something sleeps or the test advances it. */
function fakeClock(): Clock & { t: number; slept: number[] } {
  const c = {
    t: 0,
    slept: [] as number[],
    now: () => c.t,
    sleep: async (ms: number) => {
      c.slept.push(ms);
      c.t += ms;
    },
  };
  return c;
}

/** Refactor PR 2a — one Pacer spaces the CLI's API, Auth0 token and Auth0 management requests. */
describe("Pacer", () => {
  it("never waits on the first turn", async () => {
    const clock = fakeClock();
    clock.t = 5_000;
    await new Pacer(1000, clock).turn();
    expect(clock.slept).toEqual([]);
  });

  it("waits exactly the rest of the gap on a turn inside it, and not at all after it", async () => {
    const clock = fakeClock();
    const pacer = new Pacer(1000, clock);
    await pacer.turn();
    clock.t += 300;
    await pacer.turn();
    expect(clock.slept).toEqual([700]);
    clock.t += 1500;
    await pacer.turn();
    expect(clock.slept).toEqual([700]);
  });

  it("holdFor pushes the next turn back to now + ms", async () => {
    const clock = fakeClock();
    const pacer = new Pacer(1000, clock);
    await pacer.turn();
    pacer.holdFor(2000);
    await pacer.turn();
    expect(clock.slept).toEqual([2000]);
  });

  it("a holdFor shorter than the remaining gap leaves the next turn where it was", async () => {
    const clock = fakeClock();
    const pacer = new Pacer(1000, clock);
    await pacer.turn();
    clock.t += 300;
    pacer.holdFor(100);
    await pacer.turn();
    expect(clock.slept).toEqual([700]);
  });
});

describe("minor 863 — overlapping turns queue", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  const timerClock = (): Clock => ({ now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) });

  it("minor 863: two overlapping turns start gapMs apart", async () => {
    vi.useFakeTimers();
    const pacer = new Pacer(1000, timerClock());
    const t0 = Date.now();
    await pacer.turn();
    const starts: number[] = [];
    const a = pacer.turn().then(() => starts.push(Date.now() - t0));
    const b = pacer.turn().then(() => starts.push(Date.now() - t0));
    await vi.advanceTimersByTimeAsync(3000);
    await Promise.all([a, b]);
    expect(starts).toEqual([1000, 2000]);
  });

  it("Review Focus 2: a holdFor while a turn is queued pushes it back", async () => {
    vi.useFakeTimers();
    const pacer = new Pacer(1000, timerClock());
    const t0 = Date.now();
    await pacer.turn();
    let at = -1;
    const a = pacer.turn().then(() => {
      at = Date.now() - t0;
    });
    pacer.holdFor(5000);
    await vi.advanceTimersByTimeAsync(6000);
    await a;
    expect(at).toBe(5000);
  });

  it("minor 1318: a holdFor that lands while a turn sleeps pushes that turn and the one queued behind it back", async () => {
    vi.useFakeTimers();
    const pacer = new Pacer(200, timerClock());
    const t0 = Date.now();
    await pacer.turn();
    const starts: number[] = [];
    const a = pacer.turn().then(() => starts.push(Date.now() - t0));
    const b = pacer.turn().then(() => starts.push(Date.now() - t0));
    await vi.advanceTimersByTimeAsync(50);
    pacer.holdFor(1000);
    await vi.advanceTimersByTimeAsync(3000);
    await Promise.all([a, b]);
    expect(starts).toEqual([1050, 1250]);
  });
});
