import { describe, expect, it, vi } from "vitest";

// The test setup mocks both seams for every file (refactor PR 11c); this file checks the real ones.
vi.unmock("./reportError");
vi.unmock("./track");
// Spec 13.2: `track` hands its event to the real sender, which drops it while none is started.
vi.unmock("./telemetrySender");

import * as described from "./describeError";
import { installSender, reportError, type ErrorReport } from "./reportError";
import { track } from "./track";

// The real describer, wrapped so one test can make it throw.
vi.mock("./describeError", async (importOriginal) => {
  const real = await importOriginal<typeof described>();
  return { ...real, describeError: vi.fn(real.describeError) };
});

/**
 * The seams are no-ops by design (Spec 04.1 §9); what matters is that they
 * exist with the 04.0-specified signatures, never throw, and return nothing —
 * so a caller can fire-and-forget from an error path without a try/catch.
 */
describe("observability seams — reportError / track (Spec 04.1 §9)", () => {
  it("are the real modules here, not the test setup's spies", () => {
    expect(vi.isMockFunction(reportError)).toBe(false);
    expect(vi.isMockFunction(track)).toBe(false);
  });

  // Refactor 2 PR 3b-2 review: it returns whether a sender took the report; with none installed, false.
  it("reportError accepts any error with a context and, with no sender installed, returns false", () => {
    const context = { source: "app", op: "boundary-root" } as const;
    expect(reportError(new Error("boom"), context)).toBe(false);
    expect(reportError("a string", context)).toBe(false);
    expect(reportError(undefined, context)).toBe(false);
    expect(reportError(null, { ...context, path: "/v1/x" })).toBe(false);
  });

  it("track accepts an event name with or without props and returns undefined", () => {
    expect(track("profile_saved")).toBeUndefined();
    expect(track("profile_saved", { fields: 2, ok: true, env: "test" })).toBeUndefined();
  });
});

describe("refactor 2 PR 3a §3.1 — reportError describes before it sends", () => {
  it("hands the sender the description and the context, never the error itself", () => {
    const sent: ErrorReport[] = [];
    installSender((report) => sent.push(report));
    try {
      expect(reportError(new Error("secret text"), { source: "app", op: "boundary-root" })).toBe(true);
    } finally {
      installSender(null);
    }
    expect(sent).toEqual([{ description: { thrown: "Error", frames: expect.any(String) }, context: { source: "app", op: "boundary-root" } }]);
    expect(JSON.stringify(sent[0])).not.toContain("secret text");
  });

  it("installSender(null) restores the no-op", () => {
    const fn = vi.fn();
    installSender(fn);
    installSender(null);
    reportError(new Error("x"), { source: "app", op: "boundary-root" });
    expect(fn).not.toHaveBeenCalled();
  });

  it("a describer or a sender that throws never makes reportError throw", () => {
    vi.mocked(described.describeError).mockImplementationOnce(() => {
      throw new Error("describe broke");
    });
    expect(() => reportError(new Error("x"), { source: "app", op: "boundary-root" })).not.toThrow();
    installSender(() => {
      throw new Error("send broke");
    });
    try {
      expect(() => reportError(new Error("x"), { source: "app", op: "boundary-root" })).not.toThrow();
    } finally {
      installSender(null);
    }
  });
});

describe("refactor 2 PR 3b-2 review — reportError says whether a sender took the report", () => {
  it("false with no sender installed, true once one is", () => {
    expect(reportError(new Error("x"), { source: "app", op: "boundary-root" })).toBe(false);
    installSender(() => {});
    try {
      expect(reportError(new Error("x"), { source: "app", op: "boundary-root" })).toBe(true);
    } finally {
      installSender(null);
    }
  });

  it("false when the sender throws", () => {
    installSender(() => {
      throw new Error("send failed");
    });
    try {
      expect(reportError(new Error("x"), { source: "app", op: "boundary-root" })).toBe(false);
    } finally {
      installSender(null);
    }
  });
});
