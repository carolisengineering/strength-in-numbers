import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { observability } from "../../../test/observabilityStub";
import type { SendOutcome } from "./runSend";
import { SendRegistry, sendRegistryFor } from "./sendRegistry";

const OUTCOME: SendOutcome = { kind: "failed", reason: "bad_key" };

/** A promise the test resolves itself. */
function held() {
  let resolve: (o: SendOutcome) => void = () => {};
  const promise = new Promise<SendOutcome>((r) => (resolve = r));
  return { promise, resolve };
}

describe("SendRegistry (refactor PR 14c)", () => {
  it("Review Focus 1: a second join while the first runs gets the first's promise and starts nothing", async () => {
    const registry = new SendRegistry();
    const run = held();
    const start = vi.fn(() => run.promise);
    const first = registry.join("w1", start);
    const second = registry.join("w1", start);
    expect(start).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    run.resolve(OUTCOME);
    await expect(first).resolves.toBe(OUTCOME);
  });

  it("Review Focus 1: once the run settles, the next join starts a new one", async () => {
    const registry = new SendRegistry();
    const start = vi.fn(async () => OUTCOME);
    await registry.join("w1", start);
    await registry.join("w1", start);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("a run that rejects is forgotten too", async () => {
    const registry = new SendRegistry();
    const start = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce(OUTCOME);
    await expect(registry.join("w1", start)).rejects.toThrow("boom");
    await expect(registry.join("w1", start)).resolves.toBe(OUTCOME);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("each workout has its own run", () => {
    const registry = new SendRegistry();
    const start = vi.fn(() => held().promise);
    registry.join("w1", start);
    registry.join("w2", start);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("Review Focus 3: settle with an outcome sets the landed entry, and settle with undefined deletes it", () => {
    const registry = new SendRegistry();
    expect(registry.landed("w1")).toBeNull();
    const landed = { outcome: OUTCOME, base: "sent" as const };
    registry.settle("w1", landed);
    expect(registry.landed("w1")).toBe(landed);
    expect(registry.landed("w2")).toBeNull();
    registry.settle("w1", undefined);
    expect(registry.landed("w1")).toBeNull();
  });

  it("Review Focus 2: two query clients share nothing; the same client gets the same registry", () => {
    const a = new QueryClient();
    const b = new QueryClient();
    expect(sendRegistryFor(a)).toBe(sendRegistryFor(a));
    expect(sendRegistryFor(a)).not.toBe(sendRegistryFor(b));
    const start = vi.fn(() => held().promise);
    sendRegistryFor(a).join("w1", start);
    sendRegistryFor(b).join("w1", start);
    expect(start).toHaveBeenCalledTimes(2);
    sendRegistryFor(a).settle("w1", { outcome: OUTCOME, base: "sent" });
    expect(sendRegistryFor(b).landed("w1")).toBeNull();
  });
});

describe("SendRegistry running (#451)", () => {
  it("running is true from join until the run settles, and subscribers hear both changes (#451)", async () => {
    const registry = new SendRegistry();
    const heard = vi.fn();
    registry.subscribe(heard);
    const run = held();
    expect(registry.running("w1")).toBe(false);
    const p = registry.join("w1", () => run.promise);
    expect(registry.running("w1")).toBe(true);
    expect(heard).toHaveBeenCalledTimes(1);
    // A join that only joins does not notify.
    registry.join("w1", () => run.promise);
    expect(heard).toHaveBeenCalledTimes(1);
    run.resolve(OUTCOME);
    await p;
    expect(registry.running("w1")).toBe(false);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("Review Focus 1: a run that rejects clears running and notifies (#451)", async () => {
    const registry = new SendRegistry();
    const heard = vi.fn();
    registry.subscribe(heard);
    await expect(registry.join("w1", () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(registry.running("w1")).toBe(false);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("Review Focus 2: a run for one workout leaves another not running (#451)", () => {
    const registry = new SendRegistry();
    registry.join("w1", () => held().promise);
    expect(registry.running("w1")).toBe(true);
    expect(registry.running("w2")).toBe(false);
  });

  it("Review Focus 3: an unsubscribed listener hears nothing more (#451)", async () => {
    const registry = new SendRegistry();
    const heard = vi.fn();
    const off = registry.subscribe(heard);
    off();
    await registry.join("w1", async () => OUTCOME);
    expect(heard).not.toHaveBeenCalled();
  });
});

describe("minor 1115 — a listener that throws is reported and skipped", () => {
  it("minor 1115: join still returns and resolves with the outcome, the next listener hears both changes, running clears, and each throw is reported", async () => {
    const registry = new SendRegistry();
    const boom = new Error("listener");
    registry.subscribe(() => {
      throw boom;
    });
    const heard = vi.fn();
    registry.subscribe(heard);
    const run = held();
    const p = registry.join("w1", () => run.promise);
    expect(heard).toHaveBeenCalledTimes(1);
    run.resolve(OUTCOME);
    await expect(p).resolves.toBe(OUTCOME);
    expect(heard).toHaveBeenCalledTimes(2);
    expect(registry.running("w1")).toBe(false);
    const tags = { source: "hevy-send", op: "send-registry-listener" };
    expect(observability.reportError.mock.calls).toEqual([
      [boom, tags],
      [boom, tags],
    ]);
  });
});
