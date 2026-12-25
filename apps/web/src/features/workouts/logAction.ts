import { createContext, useSyncExternalStore } from "react";
import { formatClock, type Modality } from "@sin/core";

import { formatCount } from "./format";
import { parseDraft, type SetDraft } from "./setDraft";
import { noSubscribe } from "../../ui/noSubscribe";

/**
 * Spec 17.1 §6.6: the bar button's visible text. Mirrors `formatSet`'s core: the weight unit is appended only when it
 * differs from the profile's; a distance always carries its unit. "Log set" while the draft does not parse.
 * Spec 17.8 AC15 (D6): weight and distance are grouped like the logged row ("Log 1,000 m · 25:00"); the field keeps
 * its own ungrouped text.
 * Spec 17.9 AC21: the dock's edit says "Save …" with the same body, and "Save set" while the draft does not parse.
 */
export function actionLabel(verb: "Log" | "Save", modality: Modality, draft: SetDraft, unitPreference: "kg" | "lb"): string {
  const parsed = parseDraft(modality, draft);
  if (!parsed.ok) return `${verb} set`;
  const body = parsed.body;
  const unit = body.weightUnit !== undefined && body.weightUnit !== unitPreference ? ` ${body.weightUnit}` : "";
  const weight = body.weight === undefined || body.weight === null ? "" : `${formatCount(body.weight)}${unit}`;
  const reps = body.reps ?? 0;
  const duration = formatClock(body.durationS ?? 0);
  switch (modality) {
    case "weight_reps":
      return `${verb} ${weight} × ${reps}`;
    case "weighted_bodyweight":
      return `${verb} +${weight} × ${reps}`;
    case "bodyweight_reps":
      return `${verb} ${reps} ${reps === 1 ? "rep" : "reps"}`;
    case "duration":
      return `${verb} ${duration}`;
    case "distance_duration":
      return `${verb} ${formatCount(body.distance ?? 0)} ${body.distanceUnit ?? ""} · ${duration}`;
    // Spec 18.1 §6.5: the weight carries its unit only when it differs from the profile's, as for weight × reps.
    case "calories":
      return `${verb} ${formatCount(body.calories ?? 0)} cal`;
    case "weight_distance":
      return `${verb} ${weight} · ${formatCount(body.distance ?? 0)} ${body.distanceUnit ?? ""}`;
    case "weight_duration":
      return `${verb} ${weight} · ${duration}`;
  }
}

/** The Log bar's text (`actionLabel` with "Log"). */
export function logLabel(modality: Modality, draft: SetDraft, unitPreference: "kg" | "lb"): string {
  return actionLabel("Log", modality, draft, unitPreference);
}

/** A same-values tap within this window, with nothing typed in between, is the same tap (Spec 06.2, 17.1). */
export const DOUBLE_TAP_MS = 600;

/** What the current panel offers the bar (Spec 17.1 §6.5–§6.6). `owner` is the publishing panel. */
export interface LogAction {
  readonly owner: symbol;
  readonly label: string;
  readonly ariaLabel: string;
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly run: () => void;
}

export interface LogActionStore {
  publish(action: LogAction): void;
  /** Clears the action only if `owner` published it: an unmounting panel never clears its successor's. */
  withdraw(owner: symbol): void;
  subscribe(listener: () => void): () => void;
  getSnapshot(): LogAction | null;
  /**
   * The bar button's last tap, kept here rather than in the button: Spec 17.9 AC9's mode change remounts the bar (its
   * portal target changes), and the double-tap window must hold across that as it does across a panel swap.
   */
  lastTap: { at: number; owner: symbol } | null;
}

/**
 * D11: a value plus `subscribe`, read with `useSyncExternalStore`, so a ± tap re-renders the panel and the bar button
 * only, never the card list. One store per `ActiveSession`.
 */
export function createLogActionStore(): LogActionStore {
  let current: LogAction | null = null;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    publish(action) {
      current = action;
      emit();
    },
    withdraw(owner) {
      if (current?.owner !== owner) return;
      current = null;
      emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => current,
    lastTap: null,
  };
}

export const LogActionContext = createContext<LogActionStore | null>(null);

const NO_SNAPSHOT = () => null;

export function useLogAction(store: LogActionStore | null): LogAction | null {
  return useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getSnapshot ?? NO_SNAPSHOT);
}
