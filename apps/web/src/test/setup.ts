import "@testing-library/jest-dom/vitest";

import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, vi } from "vitest";

import { resetUserDataWritesForTests } from "../storage/storage";
import { resetHevyAutoPushForTests } from "../ui/hevyAutoPush";
import { resetKeepAwakeForTests } from "../ui/keepAwake";
import { resetThemeForTests } from "../ui/theme";
import { auth, resetAuth } from "./authStub";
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
vi.mock("../observability/reportError", () => ({ reportError: observability.reportError }));

// Spec 17.13 AC6: every file formats dates in en-US whatever the machine's locale. At module scope,
// not in a beforeAll, because test tables can format while the file is collected.
applyLocale("en-US");

// `vitest` runs with `globals: false`, so React Testing Library's automatic
// per-test unmount is not registered — do it here for every render test.
afterEach(() => {
  cleanup();
  // `logoutAndClear` trips a process-wide write block (Spec 06.1 AC13); don't let it leak across tests.
  resetUserDataWritesForTests();
  // A device preference the browser refused to store is held in memory; don't let it leak across tests.
  resetKeepAwakeForTests();
  resetThemeForTests();
  resetHevyAutoPushForTests();
  // The shared auth state and spies start each test fresh, as each file's own did once per file.
  resetAuth();
  resetObservability();
});

// Shared MSW lifecycle (Spec 04.0 §10). `error` on an unhandled request keeps a
// missing `server.use(...)` from silently hitting the network.
beforeAll(() => {
  server.listen({ onUnhandledRequest: "error" });
});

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
