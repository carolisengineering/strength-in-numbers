import type { QueryClient } from "@tanstack/react-query";
import type { HevyLinkState } from "@sin/core";

import type { SendOutcome } from "./runSend";

/**
 * The last run's outcome per workout, the link state it landed on (read after `onSettled`'s refresh) and the exercises
 * it left out. It outlives the screen (a revisit mid-send still sees "not sure"), and the section shows it only while
 * the link still reads that state.
 */
export interface Landed {
  outcome: SendOutcome;
  base: HevyLinkState["state"];
  leaveOut?: ReadonlySet<string>;
}

/**
 * Spec 20.2 AC5 (refactor PR 14c): the send-to-Hevy state of one query client — one promise per workout while a send
 * runs, so a double tap, a second mounted section or auto-push joins the run already going, and the last outcome per
 * workout. React-free; one per client through `sendRegistryFor`, so the app's one client shares one registry and each
 * test's fresh client starts empty.
 */
export class SendRegistry {
  readonly #inFlight = new Map<string, Promise<SendOutcome>>();
  readonly #landed = new Map<string, Landed>();

  /** Joins the run already going for this workout, or starts one; the entry goes once the run settles. */
  join(workoutId: string, start: () => Promise<SendOutcome>): Promise<SendOutcome> {
    const running = this.#inFlight.get(workoutId);
    if (running) return running;
    const promise = start().finally(() => this.#inFlight.delete(workoutId));
    this.#inFlight.set(workoutId, promise);
    return promise;
  }

  /** The last run's outcome for this workout, or null. */
  landed(workoutId: string): Landed | null {
    return this.#landed.get(workoutId) ?? null;
  }

  /** Records a run's outcome; `undefined` (no outcome, or no link state read) forgets the last one. */
  settle(workoutId: string, landed: Landed | undefined): void {
    if (landed === undefined) this.#landed.delete(workoutId);
    else this.#landed.set(workoutId, landed);
  }
}

const registries = new WeakMap<QueryClient, SendRegistry>();

/** The query client's registry, made on first use. */
export function sendRegistryFor(queryClient: QueryClient): SendRegistry {
  let registry = registries.get(queryClient);
  if (registry === undefined) {
    registry = new SendRegistry();
    registries.set(queryClient, registry);
  }
  return registry;
}
