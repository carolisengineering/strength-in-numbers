/**
 * Spec 13.1 §6.7 (D13, owner call 2026-12-16: `@sentry/core`, not `@sentry/node`): the only file that imports Sentry
 * (AC14), loaded with a dynamic `import()` only when tracking is on (AC1). A `ServerRuntimeClient` built by hand with
 * nothing automatic in it: no integrations, no tracing, no client reports, every data category off, and a `beforeSend`
 * that drops any event `send` didn't make. It is never handed an `Error`, only the finished event `event.ts` built.
 */
import { createStackParser, createTransport, type ErrorEvent, type Event, type ExhaustiveDataCollection } from "@sentry/core";
import { ServerRuntimeClient } from "@sentry/core/server";

import type { ErrorTrackingConfig } from "./config.js";
import { pickServerEvent, type ServerEvent } from "./event.js";
import type { EventSender } from "./tracker.js";

/** Spec 13.1 D7: the module-private token only `send` attaches. */
const OURS = Symbol("si-api error event");

/** How long one request to Sentry may take before it is aborted. */
const SEND_TIMEOUT_MS = 10_000;

/** Every data category off. Typed as the exhaustive set, so a category a new SDK version adds fails to compile. */
const ALL_OFF = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: false, response: false },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0,
} satisfies ExhaustiveDataCollection;

type EnabledConfig = Extract<ErrorTrackingConfig, { enabled: true }>;

/**
 * The client `createSentrySender` sends through. Exported so a test can call its capture methods directly and see that
 * nothing but `send`'s events leaves; nothing else should use it.
 */
export function buildSentryClient(
  config: EnabledConfig,
  onSendFailed: () => void,
  deps: { fetch?: typeof fetch } = {},
): ServerRuntimeClient {
  const fetchImpl = deps.fetch ?? fetch;
  const client = new ServerRuntimeClient({
    dsn: config.dsn,
    environment: config.environment,
    ...(config.release === undefined ? {} : { release: config.release }),
    serverName: "si-api",
    platform: "node",
    runtime: { name: "node", version: process.version },
    sampleRate: 1,
    integrations: [],
    stackParser: createStackParser(),
    // A dropped event would otherwise send a "client report" request of its own.
    sendClientReports: false,
    // The default ("stream") adds a span-streaming integration to the empty list.
    traceLifecycle: "static",
    dataCollection: ALL_OFF,
    transport: (options) =>
      createTransport(options, async (request) => {
        const response = await fetchImpl(options.url, {
          method: "POST",
          body: request.body,
          ...(options.headers === undefined ? {} : { headers: options.headers }),
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
        await response.body?.cancel().catch(() => undefined);
        return {
          statusCode: response.status,
          headers: {
            "x-sentry-rate-limits": response.headers.get("x-sentry-rate-limits"),
            "retry-after": response.headers.get("retry-after"),
          },
        };
      }),
    beforeSend: (event, hint) => (hint.data === OURS ? (pickServerEvent(event) as ErrorEvent) : null),
  });
  client.init();
  // A failed or timed-out send reports no status code.
  client.on("afterSendEvent", (_event, response) => {
    if (response.statusCode === undefined || response.statusCode >= 400) onSendFailed();
  });
  return client;
}

/** Spec 13.1 §6.6: the tracker's sender. Nothing is set on Sentry's global scope. */
export function createSentrySender(config: EnabledConfig, onSendFailed: () => void, deps: { fetch?: typeof fetch } = {}): EventSender {
  const client = buildSentryClient(config, onSendFailed, deps);
  return {
    send(event: ServerEvent) {
      client.captureEvent(event as Event, { data: OURS });
    },
    flush(ms: number) {
      return Promise.resolve(client.flush(ms));
    },
  };
}
