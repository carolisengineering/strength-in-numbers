import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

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
