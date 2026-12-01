import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../api";
import { MAPPING_OFFLINE } from "../messages";
import { mappingErrorMessage, reportMappingFailure } from "../mapping/useMappingMutations";
import { HevyError, hevyKindOf, reportHevyFailure } from "./hevyErrors";

const { reported } = vi.hoisted(() => ({ reported: [] as unknown[][] }));
vi.mock("../../../observability/reportError", () => ({ reportError: (...args: unknown[]) => void reported.push(args) }));

/** Refactor PR 3b — one kind-of-failure read and one report rule for the Hevy screens. */
describe("hevyKindOf", () => {
  it("is a HevyError's kind, and unexpected_reply for anything else", () => {
    expect(hevyKindOf(new HevyError("limit"))).toBe("limit");
    expect(hevyKindOf(new Error("boom"))).toBe("unexpected_reply");
    expect(hevyKindOf("weird")).toBe("unexpected_reply");
    expect(hevyKindOf(undefined)).toBe("unexpected_reply");
  });
});

describe("reportHevyFailure", () => {
  beforeEach(() => void reported.splice(0));

  it("reports a server or unexpected failure as a static-message HevyError, with the op", () => {
    const server = new HevyError("server");
    reportHevyFailure(server, "verify");
    reportHevyFailure(new Error("parse"), "templates");
    expect(reported).toHaveLength(2);
    expect(reported[0]).toEqual([server, { source: "hevy", op: "verify" }]);
    expect(reported[1]![0]).toBeInstanceOf(HevyError);
    expect((reported[1]![0] as HevyError).kind).toBe("unexpected_reply");
    expect(reported[1]![1]).toEqual({ source: "hevy", op: "templates" });
  });

  it("does not report an expected failure", () => {
    for (const kind of ["bad_key", "limit", "rate_limited", "rejected", "not_found", "network", "aborted"] as const) {
      reportHevyFailure(new HevyError(kind), "verify");
    }
    expect(reported).toEqual([]);
  });
});

describe("reportMappingFailure", () => {
  beforeEach(() => void reported.splice(0));
  const api = (status: number) => new ApiError({ status, type: "about:blank", title: "t", requestId: "r", errors: [] });

  it("reports an unexpected failure once and returns the message the screen shows", () => {
    const err = api(500);
    expect(reportMappingFailure(err, "mapping-patch")).toBe(mappingErrorMessage(err));
    expect(reported).toEqual([[err, { source: "hevy", op: "mapping-patch" }]]);
  });

  it("does not report an expected failure (offline, 429, 422)", () => {
    expect(reportMappingFailure(ApiError.network("r", new Error("down")), "mapping-patch")).toBe(MAPPING_OFFLINE);
    reportMappingFailure(api(429), "mapping-patch");
    reportMappingFailure(api(422), "mapping-patch");
    expect(reported).toEqual([]);
  });

  it("passes the generic sentence through, and wraps a non-Error only when asked", () => {
    expect(reportMappingFailure("odd", "mapping-patch", { generic: "Couldn't save." })).toBe("Couldn't save.");
    expect(reported[0]![0]).toBe("odd");
    reportMappingFailure("odd", "mapping-put", { wrapNonError: true });
    expect(reported[1]![0]).toBeInstanceOf(HevyError);
    expect(reported[1]![1]).toEqual({ source: "hevy", op: "mapping-put" });
  });
});
