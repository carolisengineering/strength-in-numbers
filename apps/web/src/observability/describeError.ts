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
 * A V8 call frame: `at name (url:line:col)` or `at url:line:col`, the URL `http(s)://`, `file://` or a path naming a
 * script file (`.js`, `.mjs`, `.cjs`, `.jsx`, `.ts`, `.tsx`), with no `?` or `#` (so a query string can't ride in a
 * frame, and neither can a page or API URL with an id). Exported for Spec 13.1's sender.
 */
export const FRAME_PATTERN = /^at (?:[\w$.<>[\] ]+ \()?(?:https?:\/\/|file:\/\/|\/)[^\s()?#]*\.(?:[mc]?js|jsx|tsx?):\d+:\d+\)?$/;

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
 * The stack's call frames: the header (`name: message`, or the one that is set) is removed by its own length, so a
 * line the message carries can't pass, then each line must match `FRAME_PATTERN`. Undefined when the name, message or
 * stack isn't a string, the header is empty, or the stack doesn't start with the header followed by a line break (a
 * message changed after the stack was made leaves a longer header there), or has no frame.
 */
function framesOf(error: Error): string | undefined {
  const { stack, name, message } = error;
  if (typeof stack !== "string" || typeof name !== "string" || typeof message !== "string") return undefined;
  const header = message === "" ? name : name === "" ? message : `${name}: ${message}`;
  if (header === "" || !stack.startsWith(header)) return undefined;
  if (stack.length > header.length && stack[header.length] !== "\n") return undefined;
  const frames = stack
    .slice(header.length)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => FRAME_PATTERN.test(line))
    .slice(0, MAX_FRAMES);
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
