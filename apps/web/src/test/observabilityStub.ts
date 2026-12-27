import { vi } from "vitest";

/**
 * The `track`, `reportError` and `installSender` spies every test file sees, and Spec 13.2's telemetry sender
 * (`startTelemetry`, `stopTelemetry`, `enqueue`) Web Vitals (`registerVitals`) and the screen-shown hook (`useScreenShown`). `test/setup.ts` mocks `observability/track`, `observability/reportError`
 * `observability/telemetrySender`, `observability/vitals` and `observability/useScreenShown` with them and resets them after each test, so a call is counted only in the test
 * that made it, and no suite makes a telemetry request (Spec 13.2 AC27). A file that needs another factory mocks the
 * module itself; its own mock wins.
 */
export const observability = {
  track: vi.fn(),
  reportError: vi.fn(),
  installSender: vi.fn(),
  startTelemetry: vi.fn(),
  stopTelemetry: vi.fn(),
  enqueue: vi.fn(),
  registerVitals: vi.fn(),
  useScreenShown: vi.fn(),
};

/** Forget every call and any implementation a test gave a spy. */
export function resetObservability(): void {
  for (const spy of Object.values(observability)) spy.mockReset();
}
