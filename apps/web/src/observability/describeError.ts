import { classifyApiError, type ApiErrorKind } from "../api/classifyError";
import { ApiError, PROBLEM_BASE } from "../api/problem";

/**
 * Refactor 2 PR 3a §3.1 — what a report may say about an error: a kind, a status, a slug, a class name, call frames,
 * counts. Never a message, a `cause`, a 422's field errors, a URL with an id, or a Zod path. `reportError` describes
 * every error with this before anything else sees it. Pure, React-free and DOM-free; never throws.
 */
export type ErrorDescription =
  | { readonly kind: ApiErrorKind; readonly status: number; readonly slug: string; readonly request_id?: string }
  | { readonly thrown: "HevyError"; readonly hevy_kind: string }
  | { readonly thrown: "ZodError"; readonly issue_count: number }
  | { readonly thrown: string; readonly frames?: string }
  | { readonly thrown: "non-error" };

/**
 * A V8 call frame: `at name (url:line:col)` or `at url:line:col`, the name with no free spaces (only V8's `async ` /
 * `new ` before it and `[as x]` after it, so a message can't plant a sentence as a frame), the URL `http(s)://`, `file://` or a path naming a
 * script file (`.js`, `.mjs`, `.cjs`, `.jsx`, `.ts`, `.tsx`), with no `?` or `#` (so a query string can't ride in a
 * frame, and neither can a page or API URL with an id). Exported for Spec 13.1's sender.
 */
export const FRAME_PATTERN = /^at (?:(?:async |new )?[\w$.<>[\]]+(?: \[as [\w$]+\])? \()?(?:https?:\/\/|file:\/\/|\/)[^\s()?#]*\.(?:[mc]?js|jsx|tsx?):\d+:\d+\)?$/;

/**
 * Minor 1334: a Safari or Firefox call frame, `name@url:line:col` or `@url:line:col`. The name has no free spaces
 * (dots, `/`, `<` and `*` as in `run/<` or `async*fn`), except the forms the browsers write themselves (`module code`,
 * `global code`, `eval code`, `get x`, `set x`), and the URL follows `FRAME_PATTERN`'s script-file rule. Exported for
 * Spec 13.1's sender.
 */
export const SAFARI_FRAME_PATTERN = /^(?:(?:(?:module|global|eval) code|(?:get|set) [\w$.]+|[\w$.<>/*[\]]*)@)?(?:https?:\/\/|file:\/\/|\/)[^\s()?#@]*\.(?:[mc]?js|jsx|tsx?):\d+:\d+$/;

/** A V8 frame line, whatever its URL: a stack holding one is V8's. */
const V8_LINE = /^at /;

const SLUG = /^[a-z0-9-]{1,60}$/;
const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;
const CLASS_NAME = /^[A-Za-z]{1,40}$/;
/** A Hevy kind is one of a fixed set of snake_case words; anything else is `other`. */
const HEVY_KIND = /^[a-z_]{1,40}$/;
const MAX_FRAMES = 30;
const NON_ERROR = { thrown: "non-error" } as const;

function slugOf(typeUrl: string): string {
  // As the client's own `slugFromType` reads it: an empty type is about:blank.
  if (typeUrl === "" || typeUrl === "about:blank") return "about:blank";
  if (!typeUrl.startsWith(PROBLEM_BASE)) return "other";
  const rest = typeUrl.slice(PROBLEM_BASE.length);
  return SLUG.test(rest) ? rest : "other";
}

/**
 * Minor 1334: a Safari or Firefox stack holds frames only (no message), so each `SAFARI_FRAME_PATTERN` line is kept and
 * any other line (an extension's or eval's frame) is dropped alone. A stack with a V8 `at` line is a V8 stack whose
 * header no longer matches (its message changed after it was made): nothing is kept.
 */
function safariFrames(stack: string): string[] {
  const lines = stack.split("\n").map((line) => line.trim());
  if (lines.some((line) => V8_LINE.test(line))) return [];
  return lines.filter((line) => SAFARI_FRAME_PATTERN.test(line));
}

/**
 * The stack's call frames. A V8 stack starts with the header (`name: message`, or the one that is set) and a line
 * break: the header is removed by its own length, so a line the message carries can't pass, then each line must match
 * `FRAME_PATTERN`. Any other stack is read as Safari's or Firefox's (`safariFrames`). Undefined when the name, message or stack isn't a string, or there is no frame.
 */
function framesOf(error: Error): string | undefined {
  const { stack, name, message } = error;
  if (typeof stack !== "string" || typeof name !== "string" || typeof message !== "string") return undefined;
  const header = message === "" ? name : name === "" ? message : `${name}: ${message}`;
  const v8 = header !== "" && stack.startsWith(header) && (stack.length === header.length || stack[header.length] === "\n");
  const frames = (
    v8
      ? stack
          .slice(header.length)
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => FRAME_PATTERN.test(line))
      : safariFrames(stack)
  ).slice(0, MAX_FRAMES);
  return frames.length > 0 ? frames.join("\n") : undefined;
}

export function describeError(error: unknown): ErrorDescription {
  try {
    if (error instanceof ApiError) {
      const requestId = REQUEST_ID.test(error.requestId) ? { request_id: error.requestId } : {};
      return { kind: classifyApiError(error).kind, status: error.status, slug: slugOf(error.typeUrl), ...requestId };
    }
    if (!(error instanceof Error)) return NON_ERROR;
    const { name } = error;
    // By name, not `instanceof`: `features/hevy/client/hevyErrors.ts` imports `reportError`, so importing it here would
    // be a cycle.
    const kind = (error as { kind?: unknown }).kind;
    if (name === "HevyError" && typeof kind === "string") return { thrown: "HevyError", hevy_kind: HEVY_KIND.test(kind) ? kind : "other" };
    const issues = (error as { issues?: unknown }).issues;
    if (name === "ZodError" && Array.isArray(issues)) return { thrown: "ZodError", issue_count: issues.length };
    const thrown = typeof name === "string" && CLASS_NAME.test(name) ? name : "Error";
    const frames = framesOf(error);
    return frames === undefined ? { thrown } : { thrown, frames };
  } catch {
    return NON_ERROR;
  }
}
