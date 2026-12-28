import { test as setup } from "@playwright/test";

import { E2E } from "./env";
import { warmApi } from "./helpers";
import { logIn, LOGIN_TIMEOUT_MS } from "./login";

/** Spec 06.3 §6.1 — one real login per run; a retry of the smoke logs in again (its `beforeAll`). */
setup("log in through Auth0 Universal Login", async ({ page, request }) => {
  setup.setTimeout(LOGIN_TIMEOUT_MS);
  // §6.2 — the login lands on a screen that calls the API: wake it first.
  await warmApi(request, E2E.apiUrl);
  await logIn(page);
});
