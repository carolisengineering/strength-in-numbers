import { isCancelledError } from "@tanstack/react-query";

import { reportError } from "./reportError";

/**
 * Refactor 2 PR 3b §4.1 — the nets for what React can't catch: an uncaught error, an unhandled rejection and a CSP
 * violation, each reported under `source: "window"`. `bootstrap()` installs them once per page load, before the
 * config is read, so a boot failure is covered too.
 *
 * At most `WINDOW_REPORT_LIMIT` reports per install, so a loop can't flood. A report that throws, or that raises
 * another window event while it runs, stays inside the listener. No listener calls `preventDefault`, so the browser
 * still writes its own console line.
 */
export const WINDOW_REPORT_LIMIT = 20;

/** A directive name as browsers write it (`script-src-elem`); anything else is `other`. */
const DIRECTIVE = /^[a-z-]{1,40}$/;

/** The browser's message for an error from a script on another origin, which carries no error object. */
const SCRIPT_ERROR = /^Script error\.?$/;

/** Chrome's notice that a ResizeObserver callback changed layout again: not a failure, and never reported. */
const RESIZE_OBSERVER_LOOP = /^ResizeObserver loop /;

/**
 * The browser's report for an error from a script on another origin carries no error object (the message is
 * "Script error."), so this stands in for it. It has no stack: its frames would be this file's, not the failure's.
 */
class CrossOriginScriptError extends Error {
  constructor() {
    super("cross-origin script error");
    this.name = "CrossOriginScriptError";
    this.stack = undefined;
  }
}

/** Any other error event with no error object (a page's own `throw null`): named for what it is, with no stack. */
class ErrorWithoutObject extends Error {
  constructor() {
    super("error without an object");
    this.name = "ErrorWithoutObject";
    this.stack = undefined;
  }
}

/** What a CSP report says: a directive and where the blocked thing came from. Never the error object of a failure. */
class CspViolation extends Error {
  constructor() {
    super("csp violation");
    this.name = "CspViolation";
    this.stack = undefined;
  }
}

/** The violated directive's name, or `other`. */
function directiveOf(value: unknown): string {
  return typeof value === "string" && DIRECTIVE.test(value) ? value : "other";
}

/**
 * Where the blocked resource came from, never its path or query: a keyword the browser writes (`inline`, `eval`,
 * `data`, `blob`, `wasm-eval`) as it is; a web URL's origin; another URL's scheme only (`chrome-extension`,
 * `moz-extension`, `data`), because an extension's host is an id per install that would name the user; anything
 * else `other`.
 */
function blockedOriginOf(value: unknown): string {
  if (typeof value !== "string") return "other";
  if (DIRECTIVE.test(value)) return value;
  try {
    const { protocol, origin } = new URL(value);
    if (protocol === "http:" || protocol === "https:") return origin === "null" ? "other" : origin;
    const scheme = protocol.slice(0, -1);
    return DIRECTIVE.test(scheme) ? scheme : "other";
  } catch {
    return "other";
  }
}

/** The nets already on a window, with their remover: a second install keeps the first, so a page has one set. */
const installed = new WeakMap<Window, () => void>();

export function installWindowNets(target: Window): () => void {
  const existing = installed.get(target);
  if (existing !== undefined) return existing;
  let sent = 0;
  let reporting = false;

  /** Runs one report under the limit and the re-entry guard; nothing it does escapes. */
  const guarded = (report: () => void): void => {
    if (reporting || sent >= WINDOW_REPORT_LIMIT) return;
    reporting = true;
    sent += 1;
    try {
      report();
    } catch {
      // A net must never become a second failure.
    } finally {
      reporting = false;
    }
  };

  const onError = (event: Event): void => {
    const { error, message } = event as ErrorEvent;
    // Checked before the limit, so the notice never uses it up (code review).
    if (error == null && typeof message === "string" && RESIZE_OBSERVER_LOOP.test(message)) return;
    guarded(() => {
      const standIn = typeof message === "string" && SCRIPT_ERROR.test(message) ? new CrossOriginScriptError() : new ErrorWithoutObject();
      reportError(error ?? standIn, { source: "window", op: "error" });
    });
  };

  const onRejection = (event: Event): void => {
    const reason = (event as PromiseRejectionEvent).reason;
    // A query or mutation TanStack canceled on purpose (Review focus 3): nothing failed.
    if (isCancelledError(reason)) return;
    guarded(() => {
      reportError(reason, { source: "window", op: "unhandled-rejection" });
    });
  };

  const onViolation = (event: Event): void => {
    guarded(() => {
      const { violatedDirective, blockedURI } = event as SecurityPolicyViolationEvent;
      reportError(new CspViolation(), {
        source: "window",
        op: "csp",
        directive: directiveOf(violatedDirective),
        blocked_origin: blockedOriginOf(blockedURI),
      });
    });
  };

  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  target.addEventListener("securitypolicyviolation", onViolation);
  const remove = (): void => {
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onRejection);
    target.removeEventListener("securitypolicyviolation", onViolation);
    installed.delete(target);
  };
  installed.set(target, remove);
  return remove;
}
