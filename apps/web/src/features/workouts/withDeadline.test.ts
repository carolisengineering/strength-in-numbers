import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { withDeadline } from "./withDeadline";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Records how a promise settled without awaiting it. */
function watch<T>(promise: Promise<T>): { state: "pending" | "resolved" | "rejected"; value?: unknown } {
  const seen: { state: "pending" | "resolved" | "rejected"; value?: unknown } = { state: "pending" };
  promise.then(
    (value) => Object.assign(seen, { state: "resolved", value }),
    (value) => Object.assign(seen, { state: "rejected", value }),
  );
  return seen;
}

describe("refactor 2 PR 7 — withDeadline", () => {
  it("settles with the work's value when the work wins, never calls onTimeout, and clears the timer", async () => {
    const onTimeout = vi.fn(() => "late");
    const seen = watch(withDeadline(() => Promise.resolve("done"), 1000, onTimeout));
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual({ state: "resolved", value: "done" });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it("passes the work's rejection on, and clears the timer", async () => {
    const failure = new Error("refused");
    const seen = watch(withDeadline(() => Promise.reject(failure), 1000, () => "late"));
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual({ state: "rejected", value: failure });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("calls onTimeout once, only when the timer fires (Review focus 2), and rejects with what it throws", async () => {
    const timedOut = new Error("timed out");
    const onTimeout = vi.fn((): never => {
      throw timedOut;
    });
    const seen = watch(withDeadline(() => new Promise<string>(() => {}), 1000, onTimeout));
    await vi.advanceTimersByTimeAsync(999);
    expect(onTimeout).not.toHaveBeenCalled();
    expect(seen.state).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(seen).toEqual({ state: "rejected", value: timedOut });
  });

  it("resolves with what onTimeout returns (the quiet case)", async () => {
    const seen = watch(withDeadline(() => new Promise<void>(() => {}), 1000, () => undefined));
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen).toEqual({ state: "resolved", value: undefined });
  });

  it("sets its timer before it starts the work, so work timed for the same instant loses (Review focus 1)", async () => {
    const order: string[] = [];
    const seen = watch(
      withDeadline(
        () => {
          order.push("work started");
          return new Promise<string>((resolve) => setTimeout(() => resolve("done"), 1000));
        },
        1000,
        () => {
          order.push("timed out");
          return "late";
        },
      ),
    );
    expect(order).toEqual(["work started"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen).toEqual({ state: "resolved", value: "late" });
    expect(order).toEqual(["work started", "timed out"]);
  });

  it("clears the timer when starting the work throws", async () => {
    const failure = new Error("threw at once");
    const seen = watch(
      withDeadline(
        () => {
          throw failure;
        },
        1000,
        () => "late",
      ),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual({ state: "rejected", value: failure });
    expect(vi.getTimerCount()).toBe(0);
  });
});
