import { describe, expect, it } from "vitest";
import { eachAccount } from "../src/node/each-account.ts";
import { FakeApi } from "./fake-api.ts";

describe("refactor 2 PR 4a §2.2 — a per-account failure names the account by number", () => {
  it("runs one account at a time, in order, and returns the results in order", async () => {
    const apis = [new FakeApi(), new FakeApi(), new FakeApi()];
    const order: number[] = [];
    let running = 0;
    const results = await eachAccount(apis, async (api, i) => {
      running += 1;
      expect(running).toBe(1);
      order.push(i);
      await Promise.resolve();
      running -= 1;
      return apis.indexOf(api as FakeApi) * 10;
    });
    expect(order).toEqual([0, 1, 2]);
    expect(results).toEqual([0, 10, 20]);
  });

  it("a rejection is rethrown as account #n and the later accounts are never called", async () => {
    const called: number[] = [];
    const run = eachAccount([new FakeApi(), new FakeApi(), new FakeApi()], async (_api, i) => {
      called.push(i);
      if (i === 1) throw new Error("x");
      return i;
    });
    await expect(run).rejects.toThrow(/^account #2: x$/);
    expect(called).toEqual([0, 1]);
  });

  it("a thrown non-Error is named too", async () => {
    await expect(
      eachAccount([new FakeApi()], async () => {
        throw "plain";
      }),
    ).rejects.toThrow(/^account #1: plain$/);
  });
});
