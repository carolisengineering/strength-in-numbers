import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The test setup mocks this module for every file (Spec 13.2 AC27); this file checks the real one.
vi.unmock("./vitals");

import { observability } from "../test/observabilityStub";
import { resetDesktop, setDesktop } from "../test/desktop";
import { registerVitals, resetVitalsForTests, type VitalsLib } from "./vitals";

type Report = (metric: { name: string; value: number }) => void;

/** A stand-in for `web-vitals`: records each registration's callback. */
function fakeLib() {
  const callbacks: Record<"LCP" | "INP" | "CLS", Report[]> = { LCP: [], INP: [], CLS: [] };
  const lib = {
    onLCP: (fn: Report) => callbacks.LCP.push(fn),
    onINP: (fn: Report) => callbacks.INP.push(fn),
    onCLS: (fn: Report) => callbacks.CLS.push(fn),
  } as unknown as VitalsLib;
  return { lib, callbacks };
}

beforeEach(() => resetVitalsForTests());
afterEach(() => resetDesktop());

describe("13.2 AC25 — Web Vitals", () => {
  it("registers each of LCP, INP and CLS once per page, however often it is called", () => {
    const { lib, callbacks } = fakeLib();
    registerVitals(lib);
    registerVitals(lib);
    expect([callbacks.LCP.length, callbacks.INP.length, callbacks.CLS.length]).toEqual([1, 1, 1]);
  });

  it("adds each reading to the batch with its form factor", () => {
    const { lib, callbacks } = fakeLib();
    registerVitals(lib);
    callbacks.LCP[0]!({ name: "LCP", value: 2400 });
    callbacks.INP[0]!({ name: "INP", value: 168 });
    callbacks.CLS[0]!({ name: "CLS", value: 0.08 });
    expect(observability.enqueue.mock.calls).toEqual([
      [{ kind: "vital", vital: "LCP", value: 2400, form: "phone" }],
      [{ kind: "vital", vital: "INP", value: 168, form: "phone" }],
      [{ kind: "vital", vital: "CLS", value: 0.08, form: "phone" }],
    ]);
  });

  it("reads the form factor when the reading arrives", () => {
    const { lib, callbacks } = fakeLib();
    registerVitals(lib);
    setDesktop(true);
    callbacks.INP[0]!({ name: "INP", value: 90 });
    expect(observability.enqueue).toHaveBeenLastCalledWith({ kind: "vital", vital: "INP", value: 90, form: "desktop" });
  });

  it("a reading that can't be added never throws", () => {
    const { lib, callbacks } = fakeLib();
    registerVitals(lib);
    observability.enqueue.mockImplementation(() => {
      throw new Error("no");
    });
    expect(() => callbacks.LCP[0]!({ name: "LCP", value: 1 })).not.toThrow();
  });

  it("a library that throws on registration never throws", () => {
    const lib = { onLCP: () => { throw new Error("no"); }, onINP: () => {}, onCLS: () => {} } as unknown as VitalsLib;
    expect(() => registerVitals(lib)).not.toThrow();
  });
});
