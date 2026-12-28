import { expect, type Page } from "@playwright/test";

import { AUTH_STATE, E2E } from "./env";
import { NAMES, raceLoginOutcome } from "./helpers";

/** The same error with the password cut out of its text. */
function withoutPassword(error: unknown): Error {
  const clean = (text: string) => text.replaceAll(E2E.password, "[password]");
  const source = error instanceof Error ? error : new Error(String(error));
  const safe = new Error(clean(source.message));
  safe.name = source.name;
  safe.stack = clean(source.stack ?? safe.message);
  return safe;
}

/**
 * Room for a full API warm-up (up to 4 min) and then a login that waits out every step. The whole-test timeout must not
 * be what ends a login: that would skip `logIn`'s own clean-up.
 */
export const LOGIN_TIMEOUT_MS = 12 * 60_000;

/**
 * Spec 06.3 §6.1 — drive the real Universal Login in `page` and save the Auth0 session cookie + hint cookie to
 * `AUTH_STATE`. Tokens stay memory-only in the page. Handles both the single-page and the identifier-first login
 * prompts. The page must start signed out, and the caller wakes the API first (§6.2).
 *
 * Never trace the login (§7): a trace records the typed password. A failure's files are public too, so none may hold it:
 * the page tree Playwright saves shows a password field's value, and a failed `fill` quotes what it was typing.
 */
export async function logIn(page: Page): Promise<void> {
  const workouts = `${E2E.baseUrl}/app/workouts`;
  await page.goto(workouts);
  await page.getByRole("button", { name: NAMES.logIn }).or(page.getByRole("link", { name: NAMES.logIn })).click();
  await page.waitForURL(/\.auth0\.com\//);

  await page.locator('input[name="username"], input[name="email"]').first().fill(E2E.username);
  const password = page.locator('input[name="password"]');
  if (!(await password.isVisible())) {
    await page.getByRole("button", { name: "Continue", exact: true }).click();
  }
  await expect(password).toBeEditable();
  try {
    await password.fill(E2E.password);
    await page.getByRole("button", { name: "Continue", exact: true }).click();

    // Bad credentials leave Universal Login showing an error: fail with it, not a 60 s timeout.
    const loginError = page.getByText(/wrong (email|username) or password|blocked|too many/i);
    const outcome = await raceLoginOutcome(page, workouts, loginError, 60_000);
    if (outcome === "rejected") {
      throw new Error(`e2e: Auth0 rejected the test user: ${await loginError.first().innerText()}`);
    }
  } catch (error) {
    await password.fill("", { timeout: 2_000 }).catch(() => {}); // the field may be gone
    throw withoutPassword(error);
  }
  await expect(
    page.getByRole("button", { name: NAMES.startWorkout }).or(page.getByRole("button", { name: NAMES.addExercise })),
  ).toBeVisible();
  await page.context().storageState({ path: AUTH_STATE });
}
