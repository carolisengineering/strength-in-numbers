import { afterEach, describe, expect, it, vi } from "vitest";
import { expectConsoleError } from "../helpers/console-guard.js";
import { runThenClean } from "../integration/cross-user/run-then-clean.js";

describe("minor 735 — a cleanup error never hides the case's own failure", () => {
  const fails = (message: string) => () => Promise.reject(new Error(message));
  const passes = () => Promise.resolve();

  afterEach(() => vi.restoreAllMocks());

  it("a failing run and a failing cleanup reject with the run's error", async () => {
    expectConsoleError("the cleanup failed too");
    await expect(runThenClean(fails("the case"), fails("the cleanup"))).rejects.toThrow("the case");
  });

  it("minor 776: when both fail, the cleanup's error is the case error's cause and is printed", async () => {
    const printed = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const error = await runThenClean(fails("the case"), fails("the cleanup")).catch((e: unknown) => e);
    expect((error as Error).message).toBe("the case");
    expect(((error as Error).cause as Error).message).toBe("the cleanup");
    expect(printed).toHaveBeenCalledTimes(1);
    expect(printed.mock.calls[0]).toContainEqual(expect.objectContaining({ message: "the cleanup" }));
  });

  it("minor 776: a case error that already has a cause keeps it; the cleanup's error is still printed", async () => {
    const printed = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const own = new Error("the case's own cause");
    const error = await runThenClean(() => Promise.reject(new Error("the case", { cause: own })), fails("the cleanup")).catch((e: unknown) => e);
    expect((error as Error).message).toBe("the case");
    expect((error as Error).cause).toBe(own);
    expect(printed).toHaveBeenCalledTimes(1);
    expect(printed.mock.calls[0]).toContainEqual(expect.objectContaining({ message: "the cleanup" }));
  });

  it("a passing run and a failing cleanup reject with the cleanup's error", async () => {
    await expect(runThenClean(passes, fails("the cleanup"))).rejects.toThrow("the cleanup");
  });

  it("both passing resolve, with the cleanup called once after the run", async () => {
    const order: string[] = [];
    const cleanup = vi.fn(async () => void order.push("cleanup"));
    await expect(runThenClean(async () => void order.push("run"), cleanup)).resolves.toBeUndefined();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["run", "cleanup"]);
  });

  it("with no cleanup, the run's outcome", async () => {
    await expect(runThenClean(passes, undefined)).resolves.toBeUndefined();
    await expect(runThenClean(fails("the case"), undefined)).rejects.toThrow("the case");
  });

  it("the cleanup runs even when the case fails", async () => {
    const cleanup = vi.fn(passes);
    await expect(runThenClean(fails("the case"), cleanup)).rejects.toThrow("the case");
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});
