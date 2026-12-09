import { describe, expect, it } from "vitest";

import * as client from "./client";
import * as barrel from "./index";
import { classifyApiError } from "./classifyError";
import { ApiError, SESSION_EXPIRED_TITLE } from "./problem";

/** Every own field of an ApiError, plus the Error fields that are not enumerable. */
function fieldsOf(error: ApiError): Record<string, unknown> {
  return { ...error, message: error.message, name: error.name, cause: error.cause, hasCause: "cause" in error };
}

const cause = new TypeError("boom");

describe("ApiError factories build the same error as the literals they replace", () => {
  it("sessionExpired", () => {
    const built = ApiError.sessionExpired("req-1", cause);
    const literal = new ApiError({
      status: 0,
      type: "about:blank",
      title: SESSION_EXPIRED_TITLE,
      detail: "Could not obtain an access token.",
      requestId: "req-1",
      isNetworkError: false,
      cause,
    });
    expect(built).toBeInstanceOf(ApiError);
    expect(fieldsOf(built)).toEqual(fieldsOf(literal));
  });

  it("unserializable", () => {
    const built = ApiError.unserializable("req-2", cause);
    const literal = new ApiError({
      status: 0,
      type: "about:blank",
      title: "Invalid request body",
      detail: "The request body could not be serialized to JSON.",
      requestId: "req-2",
      isNetworkError: false,
      cause,
    });
    expect(built).toBeInstanceOf(ApiError);
    expect(fieldsOf(built)).toEqual(fieldsOf(literal));
  });

  it("malformed, with a cause (a 2xx body that is not valid JSON)", () => {
    const detail = "The server returned a 2xx response that was not valid JSON.";
    const built = ApiError.malformed(200, "req-3", detail, cause);
    const literal = new ApiError({
      status: 200,
      type: "about:blank",
      title: "Malformed response",
      detail,
      requestId: "req-3",
      isNetworkError: false,
      cause,
    });
    expect(built).toBeInstanceOf(ApiError);
    expect(fieldsOf(built)).toEqual(fieldsOf(literal));
  });

  it("malformed, without a cause (a 2xx download that is not JSON)", () => {
    const detail = "The server returned a 2xx response that was not JSON.";
    const built = ApiError.malformed(200, "req-4", detail);
    const literal = new ApiError({
      status: 200,
      type: "about:blank",
      title: "Malformed response",
      detail,
      requestId: "req-4",
      isNetworkError: false,
    });
    expect(fieldsOf(built)).toEqual(fieldsOf(literal));
    expect("cause" in built).toBe(false);
  });

  it.each([
    ["a status text", new Response(null, { status: 502, statusText: "Bad Gateway" }), 3000],
    ["no status text", new Response(null, { status: 500 }), null],
  ])("http, with %s", (_label, response, retryAfterMs) => {
    const built = ApiError.http(response, "req-5", retryAfterMs);
    const literal = new ApiError({
      status: response.status,
      type: "about:blank",
      title: response.statusText || "Request failed",
      detail: `The server responded with ${response.status}.`,
      requestId: "req-5",
      isNetworkError: false,
      retryAfterMs,
    });
    expect(built).toBeInstanceOf(ApiError);
    expect(fieldsOf(built)).toEqual(fieldsOf(literal));
  });
});

describe("isSessionExpired", () => {
  it("is true for the session-expired error", () => {
    expect(ApiError.sessionExpired("r", cause).isSessionExpired()).toBe(true);
  });

  it("is false for a network error, which never carries the session-expired title", () => {
    const network = ApiError.network("r", cause);
    expect(network.title).not.toBe(SESSION_EXPIRED_TITLE);
    expect(network.isSessionExpired()).toBe(false);
  });

  it("is false for a network error even if it were titled 'Session expired'", () => {
    const odd = new ApiError({ status: 0, type: "about:blank", title: SESSION_EXPIRED_TITLE, requestId: "r", isNetworkError: true });
    expect(odd.isSessionExpired()).toBe(false);
  });

  it("is false for a 401 and for another status-0 error", () => {
    expect(new ApiError({ status: 401, type: "about:blank", title: SESSION_EXPIRED_TITLE, requestId: "r" }).isSessionExpired()).toBe(false);
    expect(ApiError.unserializable("r", cause).isSessionExpired()).toBe(false);
  });
});

// Minor 1059: the regroup queue's 20 s limit (#399) fails the save as its own network error, which carries no request
// id: the aborted request's own id isn't known, and a made-up one points at nothing.
describe("1059 — timedOut", () => {
  it("is a status-0 network error with no request id", () => {
    const error = ApiError.timedOut(cause);
    expect(error.status).toBe(0);
    expect(error.isNetworkError).toBe(true);
    expect(error.requestId).toBe("");
    expect(error.cause).toBe(cause);
    expect(error.isTimedOut()).toBe(true);
    expect(error.isSessionExpired()).toBe(false);
  });

  it("isTimedOut is false for a network error and a lost session", () => {
    expect(ApiError.network("r", cause).isTimedOut()).toBe(false);
    expect(ApiError.sessionExpired("r", cause).isTimedOut()).toBe(false);
  });

  it("classifies as network, like any network error", () => {
    expect(classifyApiError(ApiError.timedOut(cause)).kind).toBe("network");
  });
});

describe("minor 886 — the lost-session title stays in api/problem", () => {
  it("minor 886: neither the api barrel nor the client exports SESSION_EXPIRED_TITLE", () => {
    expect("SESSION_EXPIRED_TITLE" in barrel).toBe(false);
    expect("SESSION_EXPIRED_TITLE" in client).toBe(false);
  });
});
