import { vi } from "vitest";

/**
 * The `track`, `reportError` and `installSender` spies every test file sees. `test/setup.ts` mocks `observability/track` and
 * `observability/reportError` with them and resets both after each test, so a call is counted only in the test that
 * made it. A file that needs another factory mocks the module itself; its own mock wins.
 */
export const observability = { track: vi.fn(), reportError: vi.fn(), installSender: vi.fn() };

/** Forget every call and any implementation a test gave either spy. */
export function resetObservability(): void {
  observability.track.mockReset();
  observability.reportError.mockReset();
  observability.installSender.mockReset();
}
