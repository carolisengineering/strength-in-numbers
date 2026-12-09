import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../../api";
import { MAPPING_OFFLINE } from "../messages";
import { mappingErrorMessage, reportMappingFailure } from "../mapping/useMappingMutations";
import { HevyAppFault, HevyError, hevyKindOf, reportHevyError, reportHevyFailure, type HevyReportSource } from "./hevyErrors";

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
    // minor 1143: an app fault is a static HevyAppFault under hevy-app, naming its screen and the thrown type.
    expect(reported[1]![0]).toBeInstanceOf(HevyAppFault);
    expect(reported[1]![1]).toEqual({ source: "hevy-app", screen: "hevy", op: "templates", thrown: "Error" });
  });

  it("does not report an expected failure", () => {
    for (const kind of ["bad_key", "limit", "rate_limited", "rejected", "not_found", "network", "aborted"] as const) {
      reportHevyFailure(new HevyError(kind), "verify");
    }
    expect(reported).toEqual([]);
  });

  it("minor 872: a source tags the report, and a thrown non-HevyError still goes out as a static-message HevyError", () => {
    reportHevyFailure(new TypeError("Failed at https://api.hevyapp.com/v1/exercise_templates"), "create-template", "hevy-send");
    // minor 1143: the static-message error is a HevyAppFault now, and the screen's source rides as `screen`.
    expect(reported[0]![0]).toBeInstanceOf(HevyAppFault);
    expect(reported[0]![1]).toEqual({ source: "hevy-app", screen: "hevy-send", op: "create-template", thrown: "TypeError" });
    expect(JSON.stringify(reported[0])).not.toContain("hevyapp");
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

  it("minor 873: passes the generic sentence through, and reports any non-ApiError as a static-message HevyError", () => {
    expect(reportMappingFailure("odd", "mapping-patch", { generic: "Couldn't save." })).toBe("Couldn't save.");
    reportMappingFailure(new TypeError("boom"), "mapping-put");
    // minor 1143: each is a static HevyAppFault under hevy-app.
    expect(reported[0]![0]).toBeInstanceOf(HevyAppFault);
    expect(reported[0]![1]).toEqual({ source: "hevy-app", screen: "hevy", op: "mapping-patch", thrown: "non-error" });
    expect(reported[1]![0]).toBeInstanceOf(HevyAppFault);
    expect(reported[1]![1]).toEqual({ source: "hevy-app", screen: "hevy", op: "mapping-put", thrown: "TypeError" });
  });
});

describe("minors 1142, 1143 — one report rule for the Hevy screens", () => {
  beforeEach(() => void reported.splice(0));
  const api = (status: number) => new ApiError({ status, type: "about:blank", title: "t", requestId: "r", errors: [] });

  it("minor 1142: a HevyError through reportMappingFailure is reported as itself", () => {
    const e = new HevyError("server");
    reportMappingFailure(e, "mapping-patch");
    expect(reported[0]![0]).toBe(e);
    expect(reported[0]![1]).toEqual({ source: "hevy", op: "mapping-patch" });
  });

  it("minor 1143: an app fault is a static HevyAppFault that names the thrown type and nothing it held", () => {
    reportMappingFailure(new TypeError("planted-detail-1143"), "mapping-patch", { source: "hevy-send" });
    expect(reported).toHaveLength(1);
    const [err, tags] = reported[0] as [Error, Record<string, unknown>];
    expect(err).toBeInstanceOf(HevyAppFault);
    expect(err.message).toBe("App failure on a Hevy screen");
    expect(err.name).toBe("HevyAppFault");
    expect(err.cause).toBeUndefined();
    expect(tags).toEqual({ source: "hevy-app", screen: "hevy-send", op: "mapping-patch", thrown: "TypeError" });
    expect(JSON.stringify([err.message, err.stack ?? "", tags])).not.toContain("planted-detail-1143");
  });

  it("minor 1143: an ApiError or a HevyError goes out as itself under its screen's source", () => {
    const apiError = api(500);
    const hevyError = new HevyError("limit");
    reportHevyError(apiError, { source: "hevy-send", op: "x" });
    reportHevyError(hevyError, { source: "hevy", op: "y" });
    expect(reported).toHaveLength(2);
    expect(reported[0]![0]).toBe(apiError);
    expect(reported[1]![0]).toBe(hevyError);
    expect(reported).toEqual([[apiError, { source: "hevy-send", op: "x" }], [hevyError, { source: "hevy", op: "y" }]]);
  });

  it.each([
    ["a string", "odd", "non-error"],
    ["undefined", undefined, "non-error"],
    ["a name with a space", Object.assign(new Error("m"), { name: "Bad Name" }), "Error"],
    ["a name with a colon", Object.assign(new Error("m"), { name: "A:B" }), "Error"],
    ["a 41-letter name", Object.assign(new Error("m"), { name: "A".repeat(41) }), "Error"],
    ["a 40-letter name", Object.assign(new Error("m"), { name: "A".repeat(40) }), "A".repeat(40)],
    ["ZodError", Object.assign(new Error("m"), { name: "ZodError" }), "ZodError"],
  ])("Review Focus 4: thrown is static whatever was thrown (%s)", (_label, value, expected) => {
    reportHevyError(value, { source: "hevy", op: "t" });
    expect((reported[0]![1] as { thrown: string }).thrown).toBe(expected);
  });
});

describe("minor 1151 — a report's source is one of two literals", () => {
  beforeEach(() => void reported.splice(0));
  const api = (status: number) => new ApiError({ status, type: "about:blank", title: "t", requestId: "r", errors: [] });

  it("minor 1151: a built string is a type error", () => {
    const built: string = "hevy-send";
    // @ts-expect-error minor 1151: source is a HevyReportSource
    reportHevyFailure(new HevyError("server"), "verify", built);
    // @ts-expect-error minor 1151: source is a HevyReportSource
    reportMappingFailure(api(500), "mapping-patch", { source: built });
    const ok: HevyReportSource = "hevy-send";
    expect(ok).toBe("hevy-send");
    expect(reported).toHaveLength(2);
  });
});
