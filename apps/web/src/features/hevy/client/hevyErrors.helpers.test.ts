import { describe, expect, it } from "vitest";
import { ApiError } from "../../../api";
import { MAPPING_OFFLINE } from "../messages";
import { mappingErrorMessage, reportMappingFailure } from "../mapping/useMappingMutations";
import { describeError } from "../../../observability/describeError";
import { HevyError, hevyKindOf, hevyReportable, reportHevyError, reportHevyFailure, type HevyReportSource } from "./hevyErrors";
import { blankProblem } from "../../../test/problems";
import { observability } from "../../../test/observabilityStub";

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

  it("reports a server or unexpected failure, and the app's own throw, as itself with the op", () => {
    const server = new HevyError("server");
    const parse = new Error("parse");
    reportHevyFailure(server, "verify");
    reportHevyFailure(parse, "templates");
    // Refactor 2 PR 3a §3.4: the app's own throw goes out as itself under the screen's source (was a HevyAppFault).
    expect(observability.reportError.mock.calls).toEqual([
      [server, { source: "hevy", op: "verify" }],
      [parse, { source: "hevy", op: "templates" }],
    ]);
  });

  it("does not report an expected failure", () => {
    for (const kind of ["bad_key", "limit", "rate_limited", "rejected", "not_found", "network", "aborted"] as const) {
      reportHevyFailure(new HevyError(kind), "verify");
    }
    expect(observability.reportError.mock.calls).toEqual([]);
  });

  it("minor 872: a source tags the report, and what is sent of a thrown non-HevyError never holds its message", () => {
    const thrown = new TypeError("Failed at https://api.hevyapp.com/v1/exercise_templates");
    reportHevyFailure(thrown, "create-template", "hevy-send");
    expect(observability.reportError.mock.calls).toEqual([[thrown, { source: "hevy-send", op: "create-template" }]]);
    // Refactor 2 PR 3a §3.1: reportError sends describeError's description, which drops the message.
    expect(JSON.stringify(describeError(thrown))).not.toContain("hevyapp");
  });
});

describe("reportMappingFailure", () => {
  const api = (status: number) => blankProblem(status, { requestId: "r", title: "t" });

  it("reports an unexpected failure once and returns the message the screen shows", () => {
    // Refactor 2 PR 3a final review: a reply the app can't read is the unexpected ApiError (was a 404).
    const err = ApiError.malformed(200, "r", "The server's response did not match the expected shape.");
    expect(reportMappingFailure(err, "mapping-patch")).toBe(mappingErrorMessage(err));
    expect(observability.reportError.mock.calls).toEqual([[err, { source: "hevy", op: "mapping-patch" }]]);
  });

  it("refactor 2 PR 3a final review: a 4xx from this app's API follows the send's rule: shown, not reported", () => {
    for (const status of [401, 403, 404, 409]) {
      const err = api(status);
      expect(reportMappingFailure(err, "mapping-patch")).toBe(mappingErrorMessage(err));
    }
    expect(observability.reportError.mock.calls).toEqual([]);
  });

  it("refactor 2 PR 3a §3.4: a 5xx from this app's API is expected: shown, not reported", () => {
    const err = api(500);
    expect(reportMappingFailure(err, "mapping-patch")).toBe(mappingErrorMessage(err));
    expect(observability.reportError.mock.calls).toEqual([]);
  });

  it("does not report an expected failure (offline, 429, 422)", () => {
    expect(reportMappingFailure(ApiError.network("r", new Error("down")), "mapping-patch")).toBe(MAPPING_OFFLINE);
    reportMappingFailure(api(429), "mapping-patch");
    reportMappingFailure(api(422), "mapping-patch");
    expect(observability.reportError.mock.calls).toEqual([]);
  });

  it("minor 873: passes the generic sentence through, and reports any non-ApiError as itself", () => {
    expect(reportMappingFailure("odd", "mapping-patch", { generic: "Couldn't save." })).toBe("Couldn't save.");
    const boom = new TypeError("boom");
    reportMappingFailure(boom, "mapping-put");
    expect(observability.reportError.mock.calls).toEqual([
      ["odd", { source: "hevy", op: "mapping-patch" }],
      [boom, { source: "hevy", op: "mapping-put" }],
    ]);
  });
});

describe("minors 1142, 1143 — one report rule for the Hevy screens", () => {
  const api = (status: number) => blankProblem(status, { requestId: "r", title: "t" });

  it("minor 1142: a HevyError through reportMappingFailure is reported as itself", () => {
    const e = new HevyError("server");
    reportMappingFailure(e, "mapping-patch");
    expect(observability.reportError.mock.calls[0]![0]).toBe(e);
    expect(observability.reportError.mock.calls[0]![1]).toEqual({ source: "hevy", op: "mapping-patch" });
  });

  it("minor 1143: an app fault goes out under its screen's source, and what is sent names the thrown type and nothing it held", () => {
    const thrown = new TypeError("planted-detail-1143");
    reportMappingFailure(thrown, "mapping-patch", { source: "hevy-send" });
    expect(observability.reportError.mock.calls).toEqual([[thrown, { source: "hevy-send", op: "mapping-patch" }]]);
    // Refactor 2 PR 3a §3.1: the description, not the error, is what leaves the seam.
    const description = describeError(thrown);
    expect(description).toMatchObject({ thrown: "TypeError" });
    expect(JSON.stringify(description)).not.toContain("planted-detail-1143");
  });

  it("minor 1143: an ApiError or a HevyError goes out as itself under its screen's source", () => {
    const apiError = api(500);
    const hevyError = new HevyError("limit");
    reportHevyError(apiError, { source: "hevy-send", op: "x" });
    reportHevyError(hevyError, { source: "hevy", op: "y" });
    expect(observability.reportError.mock.calls).toHaveLength(2);
    expect(observability.reportError.mock.calls[0]![0]).toBe(apiError);
    expect(observability.reportError.mock.calls[1]![0]).toBe(hevyError);
    expect(observability.reportError.mock.calls).toEqual([[apiError, { source: "hevy-send", op: "x" }], [hevyError, { source: "hevy", op: "y" }]]);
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
    // Refactor 2 PR 3a §3.1: the thrown type is now the description's, from the same rule.
    expect((describeError(observability.reportError.mock.calls[0]![0]) as { thrown: string }).thrown).toBe(expected);
  });
});

describe("minor 1151 — a report's source is one of two literals", () => {

  it("minor 1151: a built string is a type error", () => {
    const built: string = "hevy-send";
    // @ts-expect-error minor 1151: source is a HevyReportSource
    reportHevyFailure(new HevyError("server"), "verify", built);
    // @ts-expect-error minor 1151: source is a HevyReportSource
    reportMappingFailure(ApiError.malformed(200, "r", "x"), "mapping-patch", { source: built });
    const ok: HevyReportSource = "hevy-send";
    expect(ok).toBe("hevy-send");
    expect(observability.reportError.mock.calls).toHaveLength(2);
  });
});

describe("refactor 2 PR 3a §3.4 — Hevy reports keep their screen's source and follow one rule", () => {

  it("reportHevyError passes the error itself on, under the screen's source and op and nothing else", () => {
    const thrown = new TypeError("x");
    reportHevyError(thrown, { source: "hevy-send", op: "run" });
    expect(observability.reportError.mock.calls).toEqual([[thrown, { source: "hevy-send", op: "run" }]]);
  });

  const api = (status: number) => blankProblem(status, { requestId: "req-1", title: "t" });

  it.each<[string, unknown, boolean]>([
    ["a HevyError of kind server", new HevyError("server"), true],
    ["a HevyError of kind unexpected_reply", new HevyError("unexpected_reply"), true],
    ["a TypeError", new TypeError("x"), true],
    ["a thrown string", "boom", true],
    ["a HevyError of kind bad_key", new HevyError("bad_key"), false],
    ["a HevyError of kind rate_limited", new HevyError("rate_limited"), false],
    ["a HevyError of kind rejected", new HevyError("rejected"), false],
    ["a HevyError of kind limit", new HevyError("limit"), false],
    ["a HevyError of kind not_found", new HevyError("not_found"), false],
    ["a network ApiError", ApiError.network("req-1", new Error("down")), false],
    ["a 404 ApiError", api(404), false],
    ["a 422 ApiError", api(422), false],
    ["a 429 ApiError", api(429), false],
    ["a 500 ApiError (this app's own API)", api(500), false],
    ["a 503 ApiError", api(503), false],
    ["a 401 ApiError", api(401), false],
    ["a 409 ApiError", api(409), false],
    // Refactor 2 PR 3a final review: the send's rule reports an ApiError that is neither the network nor a 4xx or 5xx.
    ["a malformed 200 (a reply the app can't read)", ApiError.malformed(200, "req-1", "x"), true],
    ["an unserializable request (the app's own bug)", ApiError.unserializable("req-1", new TypeError("cyclic")), true],
  ])("hevyReportable: %s", (_label, error, expected) => {
    expect(hevyReportable(error)).toBe(expected);
  });
});
