import * as webVitals from "web-vitals";

import { formFactor } from "./formFactor";
import { enqueue } from "./telemetrySender";

/** The three `web-vitals` registrations this app uses (injected in tests). */
export type VitalsLib = Pick<typeof webVitals, "onLCP" | "onINP" | "onCLS">;

let registered = false;

/**
 * Spec 13.2 AC25, §6.4: Google's LCP, INP and CLS, once per page. Each report joins the telemetry batch as
 * `{ vital, value, form }`, with the form factor read when it arrives; a report while signed out goes nowhere
 * (`enqueue` drops it). `AppTelemetry` calls this after sign-in. Safari sends LCP and INP from 26.2 and never CLS.
 */
export function registerVitals(lib: VitalsLib = webVitals): void {
  if (registered) return;
  registered = true;
  const report = (metric: { name: string; value: number }) => {
    try {
      if (metric.name !== "LCP" && metric.name !== "INP" && metric.name !== "CLS") return;
      enqueue({ kind: "vital", vital: metric.name, value: metric.value, form: formFactor() });
    } catch {
      // A speed reading must never become a failure of its own.
    }
  };
  try {
    lib.onLCP(report);
    lib.onINP(report);
    lib.onCLS(report);
  } catch {
    // A browser the library can't read leaves the readings off.
  }
}

/** Test-only: a new page load. */
export function resetVitalsForTests(): void {
  registered = false;
}
