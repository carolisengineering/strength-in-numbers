/**
 * Spec 13.1 Phase B §6.1: the only file that imports Sentry (AC25). A `BrowserClient` built by hand with nothing
 * automatic in it: no integrations (so no global handlers, breadcrumbs or wrapped `fetch`), no tracing, no client
 * reports, every data category off, and a `beforeSend` that drops any event the sender didn't make (AC20). It is never
 * set on Sentry's global scope, so a stray `Sentry.captureException` has no client to reach. It is handed only the
 * finished event `sentryEvent.ts` built, never an `Error`. The transport is the last gate: it sends an envelope only
 * when every item in it is an object `beforeSend` returned, because the SDK's own internal-error event skips
 * `beforeSend`.
 */
import {
  BrowserClient,
  defaultStackParser,
  makeFetchTransport,
  type ErrorEvent,
  type Event,
  type ExhaustiveDataCollection,
} from "@sentry/browser";

import type { Config } from "../config";
import type { ErrorReport } from "./reportError";
import { buildWebEvent, pickWebEvent, repeatKey } from "./sentryEvent";

/** Spec 13.1 D7: the module-private token only the sender attaches. */
const OURS = Symbol("si-web error event");

/** AC22: at most this many distinct reports leave a page load. */
export const WEB_EVENT_LIMIT = 20;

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

const COMMIT = /^[0-9a-f]{40}$/;
const INGEST_HOST = ".ingest.us.sentry.io";

interface SenderDeps {
  fetch?: typeof fetch;
  origin?: string;
  commit?: string;
  /** Test-only: hands the built client over, so a test can call its capture methods and read its options. */
  onClient?: (client: BrowserClient) => void;
}

/**
 * Whether `dsn` is one this sender may use: an `https` DSN on Sentry's US ingest, with a key Sentry's own parser
 * takes (word characters), no secret part and a numeric project id. Anything else would be refused by the SDK later,
 * after it had already been trusted. CI checks render.yaml's DSN with the same rules (`scripts/lib/firebase-parity.mjs`
 * `dsnTheAppAccepts`); keep the two alike.
 */
function parseDsn(dsn: string): URL | null {
  let url: URL;
  try {
    url = new URL(dsn);
  } catch {
    return null;
  }
  const ok =
    url.protocol === "https:" &&
    url.hostname.endsWith(INGEST_HOST) &&
    url.port === "" &&
    /^\w+$/.test(url.username) &&
    url.password === "" &&
    /^\/\d+$/.test(url.pathname) &&
    url.search === "" &&
    url.hash === "";
  return ok ? url : null;
}

/** The deployed commit, from `<meta name="sin-commit">`, or `undefined` for anything but a full commit hash (AC3). */
function pageCommit(): string | undefined {
  try {
    return document.querySelector('meta[name="sin-commit"]')?.getAttribute("content") ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * AC3: the release is ours or absent. With none given, the browser client falls back to `window.SENTRY_RELEASE`, a
 * `sentry-release` meta tag or a build define, none of which this app sets, so whatever it put there is dropped.
 */
function withRelease(event: object, release: string | undefined): object {
  const rest = Object.fromEntries(Object.entries(event).filter(([key]) => key !== "release"));
  return release === undefined ? rest : { ...rest, release };
}

/**
 * Spec 13.1 §6.1: the sender `bootstrap()` installs with `installSender`, or `null` when tracking is off (no DSN, a
 * blank one, local, or one that fails `parseDsn`, which warns once naming the variable). Never throws.
 */
export function createSentrySender(
  config: Pick<Config, "VITE_APP_ENV" | "VITE_SENTRY_DSN">,
  deps: SenderDeps = {},
): ((report: ErrorReport) => void) | null {
  try {
    const dsn = config.VITE_SENTRY_DSN;
    if (dsn === undefined || dsn.trim() === "" || config.VITE_APP_ENV === "local") return null;
    const url = parseDsn(dsn.trim());
    if (url === null) {
      console.warn("Error tracking is off: VITE_SENTRY_DSN is not a usable Sentry DSN.");
      return null;
    }
    return buildSender(url, config.VITE_APP_ENV, deps);
  } catch {
    return null;
  }
}

function buildSender(dsn: URL, environment: string, deps: SenderDeps): (report: ErrorReport) => void {
  const commit = deps.commit ?? pageCommit();
  const release = commit !== undefined && COMMIT.test(commit) ? commit : undefined;
  const origin = deps.origin ?? location.origin;
  // Looked up at each request, so a page that replaces `fetch` later is still the one used.
  const sendFetch: typeof fetch = (input, init) => (deps.fetch ?? fetch)(input, init);
  // What `beforeSend` let through; the envelope's item is that same object, so the transport can tell ours apart.
  const passed = new WeakSet<object>();
  const ours = (payload: unknown): boolean => typeof payload === "object" && payload !== null && passed.has(payload);
  const client = new BrowserClient({
    dsn: dsn.href,
    environment,
    ...(release === undefined ? {} : { release }),
    sampleRate: 1,
    integrations: [],
    attachStacktrace: false,
    stackParser: defaultStackParser,
    sendClientReports: false,
    traceLifecycle: "static",
    dataCollection: ALL_OFF,
    transport: (options) => {
      // D18: no `keepalive` here. The SDK sets it itself while the requests in flight, this one included, total at
      // most 60 KB and number fewer than 15; forcing it past that would have the browser refuse the request outright
      // (minor 1344).
      const inner = makeFetchTransport({ ...options, fetchOptions: { referrerPolicy: "no-referrer" } }, sendFetch);
      return {
        ...inner,
        send: (envelope) => {
          const items = envelope[1] as ReadonlyArray<readonly [unknown, unknown]>;
          return items.length > 0 && items.every(([, payload]) => ours(payload)) ? inner.send(envelope) : Promise.resolve({});
        },
      };
    },
    beforeSend: (event, hint) => {
      if (hint.data !== OURS) return null;
      const picked = withRelease(pickWebEvent(event), release);
      passed.add(picked);
      return picked as ErrorEvent;
    },
  });
  client.init();
  deps.onClient?.(client);

  const seen = new Set<string>();
  return (report) => {
    try {
      // AC23: a CSP report about Sentry's own origin would report itself again on every send.
      if (report.context.op === "csp" && report.context.blocked_origin === dsn.origin) return;
      const key = repeatKey(report);
      if (seen.has(key) || seen.size >= WEB_EVENT_LIMIT) return;
      seen.add(key);
      const event = buildWebEvent(report, { origin, environment, release });
      client.captureEvent(event as Event, { data: OURS });
    } catch {
      // Review focus 1: a failed send is the end of it.
    }
  };
}
