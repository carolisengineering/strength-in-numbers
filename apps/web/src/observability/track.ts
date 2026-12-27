import { enqueue } from "./telemetrySender";

/**
 * Usage seam (Spec 04.0 §9, shipped by Spec 04.1 §9; given its body by Spec 13.2). `event` is a fixed snake_case name
 * (`profile_saved`) from `@sin/core` `TELEMETRY_EVENTS`; `props` carries only the labels, timing and dropped fields
 * that event's row names, never a token, an id, `email`, `displayName`, typed text or a training value (DESIGN §8.1,
 * §8.2). `observability/telemetry.scan.test.ts` holds every call to the table.
 *
 * The event joins the in-memory batch that `telemetrySender.ts` sends to `POST /v1/telemetry` while signed in; the API
 * keeps only totals. It never throws and never logs, so any code path can call it.
 *
 * React-free and DOM-free, like `reportError`.
 */
export type TrackProps = Readonly<Record<string, string | number | boolean>>;

export function track(event: string, props?: TrackProps): void {
  try {
    const own = props === undefined ? undefined : { ...props };
    enqueue({ kind: "event", name: event, ...(own !== undefined && Object.keys(own).length > 0 ? { props: own } : {}) });
  } catch {
    // A usage count must never become a failure of its own.
  }
}
