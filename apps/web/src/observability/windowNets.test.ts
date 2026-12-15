import { CancelledError } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { observability } from "../test/observabilityStub";
import { installWindowNets, WINDOW_REPORT_LIMIT } from "./windowNets";

/** An `unhandledrejection` event as a browser sends it; jsdom has no `PromiseRejectionEvent`. */
function rejection(reason: unknown): Event {
  const event = new Event("unhandledrejection");
  Object.defineProperty(event, "reason", { value: reason });
  return event;
}

/** A `securitypolicyviolation` event as a browser sends it; jsdom has no `SecurityPolicyViolationEvent`. */
function violation(violatedDirective: unknown, blockedURI: unknown): Event {
  const event = new Event("securitypolicyviolation");
  Object.defineProperty(event, "violatedDirective", { value: violatedDirective });
  Object.defineProperty(event, "blockedURI", { value: blockedURI });
  return event;
}

const reports = () => observability.reportError.mock.calls;

describe("refactor 2 PR 3b §4.1 — window nets", () => {
  let remove: () => void;

  beforeEach(() => {
    remove = installWindowNets(window);
  });

  afterEach(() => {
    remove();
  });

  it("reports an uncaught error with its error object", () => {
    const error = new TypeError("x");
    window.dispatchEvent(new ErrorEvent("error", { error }));
    expect(reports()).toEqual([[error, { source: "window", op: "error" }]]);
  });

  it("reports a cross-origin script error, which carries no error object, with a stand-in Error and no frames", () => {
    window.dispatchEvent(new ErrorEvent("error", { message: "Script error." }));
    expect(reports()).toHaveLength(1);
    const [reported, context] = reports()[0] as [unknown, unknown];
    expect(reported).toBeInstanceOf(Error);
    expect((reported as Error).stack).toBeUndefined();
    expect(context).toEqual({ source: "window", op: "error" });
  });

  it("does not report Chrome's ResizeObserver loop notice, which is not a failure (code review)", () => {
    window.dispatchEvent(new ErrorEvent("error", { message: "ResizeObserver loop completed with undelivered notifications." }));
    window.dispatchEvent(new ErrorEvent("error", { message: "ResizeObserver loop limit exceeded" }));
    expect(reports()).toEqual([]);
  });

  it("the notice does not count against the limit (code review)", () => {
    for (let i = 0; i < WINDOW_REPORT_LIMIT + 5; i += 1) {
      window.dispatchEvent(new ErrorEvent("error", { message: "ResizeObserver loop completed with undelivered notifications." }));
    }
    const error = new Error("real");
    window.dispatchEvent(new ErrorEvent("error", { error }));
    expect(reports()).toEqual([[error, { source: "window", op: "error" }]]);
  });

  it("a page's own throw null is not called a cross-origin error: a stack-less ErrorWithoutObject (final review)", () => {
    window.dispatchEvent(new ErrorEvent("error", { error: null, message: "Uncaught null" }));
    const [reported] = reports()[0] as [Error, unknown];
    expect(reported.name).toBe("ErrorWithoutObject");
    expect(reported.stack).toBeUndefined();
  });

  it("only Script error. becomes CrossOriginScriptError", () => {
    window.dispatchEvent(new ErrorEvent("error", { message: "Script error." }));
    expect((reports()[0]?.[0] as Error).name).toBe("CrossOriginScriptError");
  });

  it("reports an unhandled rejection with its reason", () => {
    const reason = new Error("x");
    window.dispatchEvent(rejection(reason));
    expect(reports()).toEqual([[reason, { source: "window", op: "unhandled-rejection" }]]);
  });

  it("reports a rejection whose reason is undefined without throwing", () => {
    expect(() => window.dispatchEvent(rejection(undefined))).not.toThrow();
    expect(reports()).toEqual([[undefined, { source: "window", op: "unhandled-rejection" }]]);
  });

  it("does not report a TanStack cancellation (Review focus 3)", () => {
    window.dispatchEvent(rejection(new CancelledError()));
    expect(reports()).toEqual([]);
  });

  it("reports a CSP violation with the directive and the blocked URL's origin only (Review focus 2)", () => {
    window.dispatchEvent(violation("script-src-elem", "https://evil.example/a.js?x=1#y"));
    expect(reports()).toHaveLength(1);
    const [reported, context] = reports()[0] as [unknown, unknown];
    expect(reported).toBeInstanceOf(Error);
    expect(context).toEqual({ source: "window", op: "csp", directive: "script-src-elem", blocked_origin: "https://evil.example" });
  });

  it.each(["inline", "eval", "data", "blob", "wasm-eval"])("keeps the blocked keyword %s as it is", (keyword) => {
    window.dispatchEvent(violation("script-src", keyword));
    expect(reports()[0]?.[1]).toMatchObject({ blocked_origin: keyword });
  });

  it.each([
    ["chrome-extension://abcdefghijklmnop/inject.js", "chrome-extension"],
    ["moz-extension://3f2a9c1e-0000-4000-8000-000000000000/x.js", "moz-extension"],
    ["safari-web-extension://ABC-123/x.js", "safari-web-extension"],
    ["ftp://files.example/a", "ftp"],
  ])("a non-web blocked URI %j gives only its scheme, %s, never a per-install id (code review)", (blocked, expected) => {
    window.dispatchEvent(violation("script-src", blocked));
    expect(reports()[0]?.[1]).toMatchObject({ blocked_origin: expected });
  });

  it.each([
    ["not a url at all", "other"],
    ["data:text/html,<script>x</script>", "data"],
    ["", "other"],
    [undefined, "other"],
  ])("an unparsable or originless blocked URI %j becomes %s", (blocked, expected) => {
    window.dispatchEvent(violation("img-src", blocked));
    expect(reports()[0]?.[1]).toMatchObject({ blocked_origin: expected });
  });

  it.each(["Script-Src", "script src", "x".repeat(41), "", undefined, "img-src<script>"])(
    "a directive that isn't a plain directive name (%j) becomes other",
    (directive) => {
      window.dispatchEvent(violation(directive, "inline"));
      expect(reports()[0]?.[1]).toMatchObject({ directive: "other" });
    },
  );

  it(`reports at most ${WINDOW_REPORT_LIMIT} events of any kind (Review focus 1)`, () => {
    for (let i = 0; i < 10; i += 1) window.dispatchEvent(new ErrorEvent("error", { error: new Error("x") }));
    for (let i = 0; i < 10; i += 1) window.dispatchEvent(rejection(new Error("y")));
    expect(reports()).toHaveLength(WINDOW_REPORT_LIMIT);
    window.dispatchEvent(violation("script-src", "inline"));
    window.dispatchEvent(new ErrorEvent("error", { error: new Error("z") }));
    expect(reports()).toHaveLength(WINDOW_REPORT_LIMIT);
  });

  it("a report that throws stays inside the listener (Review focus 1)", () => {
    observability.reportError.mockImplementation(() => {
      throw new Error("sender broke");
    });
    expect(() => window.dispatchEvent(new ErrorEvent("error", { error: new Error("x") }))).not.toThrow();
    expect(() => window.dispatchEvent(rejection(new Error("y")))).not.toThrow();
    expect(() => window.dispatchEvent(violation("script-src", "inline"))).not.toThrow();
  });

  it("a report that raises another window event does not report again from inside itself (Review focus 1)", () => {
    observability.reportError.mockImplementation(() => {
      window.dispatchEvent(new ErrorEvent("error", { error: new Error("from inside the report") }));
    });
    window.dispatchEvent(new ErrorEvent("error", { error: new Error("x") }));
    expect(reports()).toHaveLength(1);
  });

  it("does not cancel the browser's own handling", () => {
    const event = new ErrorEvent("error", { error: new Error("x"), cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it("a second install on the same window keeps the first set, so one event reports once", () => {
    const again = installWindowNets(window);
    expect(again).toBe(remove);
    window.dispatchEvent(new ErrorEvent("error", { error: new Error("x") }));
    expect(reports()).toHaveLength(1);
  });

  it("the remover detaches all three listeners", () => {
    remove();
    // Vitest's jsdom environment fails the run on a window error no user listener hears; this one only listens.
    const quiet = (): void => {};
    window.addEventListener("error", quiet);
    try {
      window.dispatchEvent(new ErrorEvent("error", { error: new Error("x") }));
    } finally {
      window.removeEventListener("error", quiet);
    }
    window.dispatchEvent(rejection(new Error("y")));
    window.dispatchEvent(violation("script-src", "inline"));
    expect(reports()).toEqual([]);
  });
});
