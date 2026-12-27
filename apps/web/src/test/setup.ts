import "@testing-library/jest-dom/vitest";

import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, vi } from "vitest";

import { resetUserDataWritesForTests } from "../storage/storage";
import { setTabsForTests } from "../storage/tabs";
import { fakeTabBus, immediateTabLocks } from "./tabFakes";
import { resetDevicePreferencesForTests } from "../ui/devicePreference";
import { auth, resetAuth } from "./authStub";
import { countRequests, outlivedItsTest, resetBusy, startBusy } from "./busy";
import { installConsoleGuard } from "./consoleGuard";
import { resetDockForm } from "./desktop";
import { applyLocale } from "./locale";
import { server } from "./msw/server";
import { observability, resetObservability } from "./observabilityStub";

// Every test file is signed in through `auth` and reports through `observability` (refactor PR 11c). A file that
// mocks one of these modules itself gets its own mock: its `vi.mock` runs after this one and replaces it.
// Setup must never import, even indirectly, a module it mocks: that module would load with setup's mock before a
// file's own `vi.mock` could replace it, and the file's `not.toHaveBeenCalled()` checks would pass on a spy nothing
// calls (minor 959; `sharedMocks.test.ts` walks the imports).
vi.mock("@auth0/auth0-react", () => ({ useAuth0: () => auth.state }));
vi.mock("../observability/track", () => ({ track: observability.track }));
vi.mock("../observability/reportError", () => ({
  reportError: observability.reportError,
  installSender: observability.installSender,
}));
// Spec 13.2 AC27: no suite sends telemetry. `telemetrySender.test.ts` and `AppTelemetry.test.tsx` unmock it.
vi.mock("../observability/telemetrySender", () => ({
  startTelemetry: observability.startTelemetry,
  stopTelemetry: observability.stopTelemetry,
  enqueue: observability.enqueue,
  browserSenderDeps: (post: unknown) => ({ post }),
}));
vi.mock("../observability/vitals", () => ({ registerVitals: observability.registerVitals }));
// Spec 13.2 AC24: a screen test asserts the hook's call, and no `screen_shown` joins the `track` calls it pins.
vi.mock("../observability/useScreenShown", () => ({ useScreenShown: observability.useScreenShown }));

// Refactor 2 PR 8c: an unexpected `console.error` fails the test (expect one with `expectConsoleError`). An entry here is
// the exact start of a message no test can avoid, with the reason; never a pattern that could match anything else. It
// comes before every other hook, so an error logged while a test is torn down is still that test's.
installConsoleGuard({ allow: [] });

// Spec 17.13 AC6: every file formats dates in en-US whatever the machine's locale. At module scope,
// not in a beforeAll, because test tables can format while the file is collected.
applyLocale("en-US");

// `vitest` runs with `globals: false`, so React Testing Library's automatic
// per-test unmount is not registered — do it here for every render test.
afterEach(() => {
  cleanup();
  // `logoutAndClear` trips a process-wide write block (Spec 06.1 AC13); don't let it leak across tests.
  resetUserDataWritesForTests();
  // A device preference the browser refused to store is held in memory; don't let it leak across tests. Each
  // preference module registers its reset there, so setup never imports one (they report a refusal; minor 959).
  resetDevicePreferencesForTests();
  // Spec 17.9: a test that docked the screen (`setDockForm`) leaves the next one in today's inline layout.
  resetDockForm();
  // The shared auth state and spies start each test fresh, as each file's own did once per file.
  resetAuth();
  resetObservability();
  // `quiet()` watches this test's requests and query clients only.
  resetBusy();
});

// Shared MSW lifecycle (Spec 04.0 §10). `error` on an unhandled request keeps a
// missing `server.use(...)` from silently hitting the network.
beforeAll(() => {
  server.listen({
    onUnhandledRequest: (request) => {
      // A test may end with a request still on its way, and its handlers go with it. That is no missing handler, so it
      // isn't an error (refactor 2 PR 8c). A `beforeAll` after the file's first test is taken for such a request too.
      if (!outlivedItsTest(request)) console.error(`No MSW handler for ${request.method} ${request.url}`);
      // As MSW's own "error" setting does: the fetch rejects. Returning would send the request to the real network, and
      // any other thrown value would answer it with a 500.
      throw Response.error();
    },
  });
  countRequests();
});

beforeEach(() => startBusy());

// Spec 06.6: jsdom has neither Web Locks nor `BroadcastChannel`. Every test gets one tab's worth of fakes (locks granted
// at once, a channel nobody else hears), so the outbox runs its shared-write path; a test of the fallback installs
// `null`, and a two-tab test builds its own.
beforeEach(() => setTabsForTests(fakeTabBus().tab(immediateTabLocks()).tabs));
afterEach(() => setTabsForTests(undefined));

afterEach(() => {
  server.resetHandlers();
});

afterAll(() => {
  server.close();
});

// jsdom has the <dialog> element but not its showModal()/close() methods
// (Spec 06.0 §5). The shim only toggles the `open` attribute — enough for
// component tests; real focus trapping and Escape handling are exercised by
// Spec 06.1's Playwright smoke.
if (typeof HTMLDialogElement.prototype.showModal !== "function") {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
}
