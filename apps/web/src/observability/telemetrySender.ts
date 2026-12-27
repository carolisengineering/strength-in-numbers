import { TELEMETRY_MAX_BODY_BYTES, TELEMETRY_MAX_ITEMS, telemetryBatchSchema, type FormFactor, type WebVital } from "@sin/core";

import type { QuietOutcome, QuietPost } from "../api/quietPost";
import type { TrackProps } from "./track";

/**
 * Spec 13.2 §6.5: the app's usage events and speed readings, held in memory and sent in quiet batches to
 * `POST /v1/telemetry` through `api/quietPost.ts`. React-free; the browser comes in through `SenderDeps`.
 *
 * - **When:** after `SEND_INTERVAL_MS` while items wait and the tab is visible, at once when `SEND_AT_ITEMS` wait, and
 *   once (`keepalive`) when the tab goes hidden. One request at a time, at most 50 items and 16 KB each, at most
 *   `MAX_WAITING` waiting (the oldest go first). No timer runs while the tab is hidden or nothing waits.
 * - **Failures:** the network, a 401, no token, a 429 or a 5xx keep the items for the next tick; any other refusal
 *   drops them; a 404 (an API without the route) turns sending off for the page. Nothing is ever logged or reported.
 * - **Signed in only:** `AppTelemetry` starts it inside `ProtectedLayout`; every sign-out calls `stopTelemetry()` first,
 *   which empties the batch, so the page hide that follows sends nothing. With no sender started, `enqueue` drops.
 */

export const SEND_INTERVAL_MS = 30_000;
export const SEND_AT_ITEMS = TELEMETRY_MAX_ITEMS;
export const MAX_WAITING = 100;

export type TelemetryItem =
  | { readonly kind: "event"; readonly name: string; readonly props?: TrackProps }
  | { readonly kind: "vital"; readonly vital: WebVital; readonly value: number; readonly form: FormFactor };

export interface SenderDeps {
  readonly post: QuietPost;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  isHidden(): boolean;
  onVisibilityChange(fn: () => void): () => void;
  isOnline(): boolean;
  onOnline(fn: () => void): () => void;
}

export interface TelemetrySender {
  add(item: TelemetryItem): void;
  stop(): void;
}

/** The browser's own timers, visibility and online state. */
export function browserSenderDeps(post: QuietPost): SenderDeps {
  return {
    post,
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (handle) => window.clearTimeout(handle as number),
    isHidden: () => document.visibilityState === "hidden",
    onVisibilityChange: (fn) => {
      document.addEventListener("visibilitychange", fn);
      return () => document.removeEventListener("visibilitychange", fn);
    },
    isOnline: () => navigator.onLine !== false,
    onOnline: (fn) => {
      window.addEventListener("online", fn);
      return () => window.removeEventListener("online", fn);
    },
  };
}

// A 404 means the API has no telemetry route (a rollback of Phase A): stop for the rest of the page's life.
let disabled = false;

/** The item as the API's schema would accept it alone, or null: one bad item must not cost the batch around it. */
function checked(item: TelemetryItem): TelemetryItem | null {
  const batch =
    item.kind === "event"
      ? { events: [item.props === undefined ? { name: item.name } : { name: item.name, props: { ...item.props } }] }
      : { vitals: [{ vital: item.vital, value: item.value, form: item.form }] };
  return telemetryBatchSchema.safeParse(batch).success ? item : null;
}

function bodyOf(items: readonly TelemetryItem[]): string {
  const events = items.flatMap((i) => (i.kind === "event" ? [i.props === undefined ? { name: i.name } : { name: i.name, props: i.props }] : []));
  const vitals = items.flatMap((i) => (i.kind === "vital" ? [{ vital: i.vital, value: i.value, form: i.form }] : []));
  return JSON.stringify({ ...(events.length > 0 ? { events } : {}), ...(vitals.length > 0 ? { vitals } : {}) });
}

const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/** What to do with a request's items after its answer. */
function verdict(outcome: QuietOutcome): "done" | "keep" | "drop" | "off" {
  if (outcome.kind !== "answered") return "keep";
  const { status } = outcome;
  if (status >= 200 && status < 300) return "done";
  if (status === 404) return "off";
  if (status === 401 || status === 429 || status >= 500) return "keep";
  return "drop";
}

export function createTelemetrySender(deps: SenderDeps): TelemetrySender {
  let waiting: TelemetryItem[] = [];
  let timer: unknown = null;
  let inFlight = false;
  let stopped = false;
  // After a kept failure, only the tick (or a hide) sends again: 50 waiting must not send on every new event (AC21).
  let backingOff = false;

  const trim = () => {
    if (waiting.length > MAX_WAITING) waiting = waiting.slice(waiting.length - MAX_WAITING);
  };
  const clearTick = () => {
    if (timer === null) return;
    deps.clearTimer(timer);
    timer = null;
  };
  const armTick = () => {
    if (stopped || disabled || timer !== null || waiting.length === 0 || deps.isHidden()) return;
    timer = deps.setTimer(() => {
      timer = null;
      send(false);
    }, SEND_INTERVAL_MS);
  };

  /** The longest run from the front that fits one request. */
  const take = (): { items: TelemetryItem[]; body: string } => {
    let count = Math.min(waiting.length, SEND_AT_ITEMS);
    let body = bodyOf(waiting.slice(0, count));
    while (count > 1 && byteLength(body) > TELEMETRY_MAX_BODY_BYTES) {
      count -= 1;
      body = bodyOf(waiting.slice(0, count));
    }
    return { items: waiting.slice(0, count), body };
  };

  function send(keepalive: boolean): void {
    if (stopped || disabled || inFlight || waiting.length === 0 || !deps.isOnline()) return;
    clearTick();
    const { items, body } = take();
    waiting = waiting.slice(items.length);
    inFlight = true;
    let outcome: Promise<QuietOutcome>;
    try {
      outcome = deps.post(body, { keepalive });
    } catch {
      outcome = Promise.resolve({ kind: "network" });
    }
    void outcome
      .catch((): QuietOutcome => ({ kind: "network" }))
      .then((answer) => {
        inFlight = false;
        if (stopped) return;
        const next = verdict(answer);
        if (next === "off") {
          disabled = true;
          waiting = [];
          clearTick();
          return;
        }
        backingOff = next === "keep";
        if (next === "keep") {
          waiting = [...items, ...waiting];
          trim();
        }
        if (next !== "keep" && waiting.length >= SEND_AT_ITEMS) send(false);
        else armTick();
      });
  }

  const onVisibility = () => {
    if (deps.isHidden()) {
      clearTick();
      send(true);
    } else armTick();
  };
  const unsubscribeVisibility = deps.onVisibilityChange(onVisibility);
  const unsubscribeOnline = deps.onOnline(armTick);

  return {
    add(item) {
      if (stopped || disabled) return;
      const good = checked(item);
      if (good === null) return;
      waiting.push(good);
      trim();
      if (waiting.length >= SEND_AT_ITEMS && !backingOff) send(false);
      else armTick();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearTick();
      waiting = [];
      unsubscribeVisibility();
      unsubscribeOnline();
    },
  };
}

let active: TelemetrySender | null = null;

/** Starts the page's sender (signed in, `AppTelemetry`). A second start replaces the first. */
export function startTelemetry(deps: SenderDeps): void {
  active?.stop();
  active = createTelemetrySender(deps);
}

/** Stops the sender and empties its batch without sending (every sign-out, and `AppTelemetry`'s unmount). */
export function stopTelemetry(): void {
  active?.stop();
  active = null;
}

/** Adds an item to the batch; nothing while no sender is started or sending is off. Never throws. */
export function enqueue(item: TelemetryItem): void {
  try {
    active?.add(item);
  } catch {
    // Telemetry must never become a failure of its own.
  }
}

/** Test-only: a new page load. */
export function resetTelemetryForTests(): void {
  stopTelemetry();
  disabled = false;
}
