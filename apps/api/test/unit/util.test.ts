import { describe, expect, it } from "vitest";
import { milliToDecimalString } from "@sin/core";
import { milliToNumber } from "../../src/milli.js";
import { callFrames, DAY_MS, errorClass, groupBy, isoDate, safeErrorFields } from "../../src/util.js";

/** Refactor PR 1 — the three small helpers the API wrote in place, now in one module. */
describe("errorClass — the error_class log field", () => {
  it("equals `(err as Error)?.constructor?.name ?? typeof err` on odd values", () => {
    expect(errorClass(null)).toBe("object");
    expect(errorClass(undefined)).toBe("undefined");
    expect(errorClass("x")).toBe("String");
    expect(errorClass(Object.create(null))).toBe("object");
    expect(errorClass(new TypeError("boom"))).toBe("TypeError");
  });
});

describe("isoDate — a Date's UTC calendar day", () => {
  it("is YYYY-MM-DD at both ends of the UTC day", () => {
    expect(isoDate(new Date("2026-10-05T00:00:00.000Z"))).toBe("2026-10-05");
    expect(isoDate(new Date("2026-10-05T23:59:59.999Z"))).toBe("2026-10-05");
  });
});

describe("groupBy — rows by key", () => {
  it("keeps first-seen key order and row order within a key", () => {
    const rows = [{ k: "b", n: 1 }, { k: "a", n: 2 }, { k: "b", n: 3 }];
    const grouped = groupBy(rows, (r) => r.k);
    expect([...grouped.keys()]).toEqual(["b", "a"]);
    expect(grouped.get("b")).toEqual([{ k: "b", n: 1 }, { k: "b", n: 3 }]);
    expect(grouped.get("a")).toEqual([{ k: "a", n: 2 }]);
  });

  it("gives an empty map for no rows", () => {
    expect(groupBy([] as { k: string }[], (r) => r.k).size).toBe(0);
  });
});

describe("refactor 2 PR 1 §3.2 — callFrames keeps only real call frames", () => {
  it("a plain error gives `at ` lines only, never its message", () => {
    const out = callFrames(new Error("boom"));
    expect(out).toBeDefined();
    for (const line of out!.split("\n")) expect(line).toMatch(/^at /);
    expect(out).not.toContain("boom");
  });

  it("a forged frame line inside a multi-line message is dropped with the message", () => {
    const err = new Error("line one\n    at evil (/x:1:1)\nline three");
    const out = callFrames(err);
    expect(out).toBeDefined();
    expect(out).not.toContain("evil");
    expect(out).not.toContain("line three");
  });

  it("a stack that doesn't start with `<name>: <message>` gives undefined", () => {
    const err = new Error("boom");
    err.stack = "something else\n    at real (/app/x.js:1:1)";
    expect(callFrames(err)).toBeUndefined();
  });

  it("a non-Error gives undefined", () => {
    expect(callFrames("boom")).toBeUndefined();
    expect(callFrames({ stack: "Error: x\n    at a (/a.js:1:1)" })).toBeUndefined();
  });

  it("keeps at most 30 frames", () => {
    const err = new Error("deep");
    err.stack = `Error: deep\n${Array.from({ length: 50 }, (_, i) => `    at f${i} (/app/x.js:${i + 1}:1)`).join("\n")}`;
    expect(callFrames(err)!.split("\n")).toHaveLength(30);
  });

  it("drops a line that only starts with `at ` but isn't a frame", () => {
    const err = new Error("boom");
    err.stack = "Error: boom\n    at real (/app/x.js:1:1)\n    at the end of the row someone@example.com\n    at node:internal/x:2:3";
    expect(callFrames(err)).toBe("at real (/app/x.js:1:1)\nat node:internal/x:2:3");
  });
});

describe("refactor 2 PR 1 §3.5 — safeErrorFields gives codes, never the message", () => {
  class FakePrismaError extends Error {
    code = "P2010";
    meta: { code?: string; message?: string };
    constructor(meta: { code?: string; message?: string }) {
      super("Raw query failed: row text someone@example.com");
      this.meta = meta;
    }
  }

  it("a P2010 with a SQLSTATE gives class, code and sqlstate", () => {
    const err = new FakePrismaError({ code: "40P01", message: "deadlock row text" });
    const out = safeErrorFields(err);
    expect(out).toEqual({ error_class: "FakePrismaError", code: "P2010", sqlstate: "40P01" });
    expect(JSON.stringify(out)).not.toContain("someone@example.com");
  });

  it("a SQLSTATE that isn't a five-character code is left out", () => {
    expect(safeErrorFields(new FakePrismaError({ code: "not a code!" }))).toEqual({ error_class: "FakePrismaError", code: "P2010" });
  });

  it("a plain TypeError gives its class only", () => {
    const err = new TypeError("secret text");
    const out = safeErrorFields(err);
    expect(out).toEqual({ error_class: "TypeError" });
    expect(JSON.stringify(out)).not.toContain("secret text");
  });

  it("a code that isn't a Prisma P-code is left out", () => {
    const err = Object.assign(new Error("x"), { code: "ECONNREFUSED" });
    expect(safeErrorFields(err)).toEqual({ error_class: "Error" });
  });
});

describe("refactor 2 PR 1 review — callFrames keeps every real V8 frame shape", () => {
  it("a private method, a hyphenated name and a path with a space are frames", () => {
    const err = new Error("boom");
    err.stack = [
      "Error: boom",
      "    at #go (/app/dist/x.js:1:25)",
      "    at R.#go (/app/dist/x.js:2:43)",
      "    at a-b (/app/dist/x.js:5:29)",
      "    at run (/Users/some one/app/x.js:7:1)",
    ].join("\n");
    expect(callFrames(err)).toBe(
      "at #go (/app/dist/x.js:1:25)\nat R.#go (/app/dist/x.js:2:43)\nat a-b (/app/dist/x.js:5:29)\nat run (/Users/some one/app/x.js:7:1)",
    );
  });

  it("a frame thrown from a real private method is kept", () => {
    class R {
      #go(): never {
        throw new Error("x");
      }
      run(): void {
        this.#go();
      }
    }
    let err: unknown;
    try {
      new R().run();
    } catch (e) {
      err = e;
    }
    expect(callFrames(err)).toMatch(/^at (?:R\.)?#go /);
  });

  it("an empty message's header is the name alone, and an empty name's is the message alone (as V8 writes them)", () => {
    const noMessage = new Error();
    expect(callFrames(noMessage)).toMatch(/^at /);
    const noName = new Error("m");
    noName.name = "";
    noName.stack = "m\n    at f (/app/x.js:1:1)";
    expect(callFrames(noName)).toBe("at f (/app/x.js:1:1)");
  });
});

describe("refactor 2 PR 1 review — safeErrorFields keeps a Prisma P-code only", () => {
  it.each(["P0001", "F0000", "E1234"])("%s is not a Prisma error code", (code) => {
    expect(safeErrorFields(Object.assign(new Error("x"), { code }))).toEqual({ error_class: "Error" });
  });
});

describe("refactor 2 PR 1 review — callFrames reads Node's coded errors and anonymous async frames", () => {
  it("a Node coded error (`TypeError [ERR_…]: …`) keeps its frames", () => {
    // As Node 22 prints `Buffer.from(5)` (vitest rewrites a live stack's header, so it is written out here).
    const err = Object.assign(new TypeError("The first argument must be of type string. Received type number (5)"), {
      code: "ERR_INVALID_ARG_TYPE",
    });
    err.stack =
      "TypeError [ERR_INVALID_ARG_TYPE]: The first argument must be of type string. Received type number (5)\n" +
      "    at Function.from (node:buffer:319:9)\n    at rebuild (/app/dist/records/rebuild.js:12:3)";
    expect(callFrames(err)).toBe("at Function.from (node:buffer:319:9)\nat rebuild (/app/dist/records/rebuild.js:12:3)");
  });

  it("a coded header with a forged frame in its message still drops the forged line", () => {
    const err = Object.assign(new TypeError("bad\n    at evil (/x:1:1)"), { code: "ERR_X" });
    err.stack = "TypeError [ERR_X]: bad\n    at evil (/x:1:1)\n    at real (/app/x.js:1:1)";
    expect(callFrames(err)).toBe("at real (/app/x.js:1:1)");
  });

  it("an anonymous async frame is a frame", () => {
    const err = new Error("boom");
    err.stack = "Error: boom\n    at async file:///app/x.js:1:2\n    at async Promise.all (index 0)";
    expect(callFrames(err)).toBe("at async file:///app/x.js:1:2");
  });
});

describe("refactor 2 PR 5 §2.5 — milliToNumber and DAY_MS", () => {
  it("milliToNumber goes through the decimal string", () => {
    expect(milliToNumber(102500)).toBe(Number(milliToDecimalString(102500)));
    expect(milliToNumber(102500)).toBe(102.5);
    expect(milliToNumber(1)).toBe(Number(milliToDecimalString(1)));
  });

  it("milliToNumber(0) is 0, not null", () => {
    expect(milliToNumber(0)).toBe(0);
  });

  it("milliToNumber(null) is null", () => {
    expect(milliToNumber(null)).toBeNull();
  });

  it("DAY_MS is one day in milliseconds", () => {
    expect(DAY_MS).toBe(86_400_000);
  });
});
