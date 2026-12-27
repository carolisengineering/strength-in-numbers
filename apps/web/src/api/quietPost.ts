import { newRequestId, REQUEST_ID_HEADER } from "./requestId";

/** Spec 13.2's one telemetry route (Phase A). */
export const TELEMETRY_PATH = "/v1/telemetry";

/** What a quiet send learned: the status the API answered, no token in Auth0's cache, or no answer at all. */
export type QuietOutcome = { kind: "answered"; status: number } | { kind: "no-token" } | { kind: "network" };

export type QuietPost = (body: string, options?: { keepalive?: boolean }) => Promise<QuietOutcome>;

/**
 * Spec 13.2 AC22: the telemetry send, beside `createApiClient` rather than a mode of it. It takes no `onAuthLost` and
 * never reports, so a telemetry request can't sign the lifter out or raise an error; it makes one request (no 401
 * refresh and retry), uses only a token already held (`getCachedToken`, Auth0's cache), and with none sends nothing.
 * It never throws and never reads the answer's body. React-free, like the client.
 */
export function createQuietPost(options: {
  readonly baseUrl: string;
  readonly getCachedToken: () => Promise<string | undefined>;
}): QuietPost {
  const { baseUrl, getCachedToken } = options;
  return async (body, sendOptions = {}) => {
    let token: string | undefined;
    try {
      token = await getCachedToken();
    } catch {
      token = undefined;
    }
    if (typeof token !== "string" || token === "") return { kind: "no-token" };

    let response: Response;
    try {
      response = await fetch(`${baseUrl}${TELEMETRY_PATH}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          [REQUEST_ID_HEADER]: newRequestId(),
          "Content-Type": "application/json",
        },
        body,
        ...(sendOptions.keepalive === true ? { keepalive: true } : {}),
      });
    } catch {
      return { kind: "network" };
    }
    try {
      void response.body?.cancel().catch(() => {});
    } catch {
      // A body that can't be canceled is the browser's to drop.
    }
    return { kind: "answered", status: response.status };
  };
}
