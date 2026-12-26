import type { QueryClient } from "@tanstack/react-query";

import type { TabChannel } from "../../storage/tabs";

/**
 * Spec 06.6 AC20: the meta on a live mutation whose success changes the active workout the other tabs show (a start, a
 * discard, an exercise added or removed, a section write, Change time). The provider's mutation-cache subscriber posts
 * `active-changed` on each one's success; a regroup posts from its queue's stop instead (`announceActiveChanged`).
 */
export const CROSS_TAB_ACTIVE = { crossTab: "active" } as const;

const channels = new WeakMap<QueryClient, TabChannel>();
const listeners = new WeakMap<QueryClient, Set<() => void>>();

/** The provider's channel for this query client's tab; the returned function unregisters it. */
export function registerCrossTab(queryClient: QueryClient, channel: TabChannel): () => void {
  channels.set(queryClient, channel);
  return () => {
    if (channels.get(queryClient) === channel) channels.delete(queryClient);
  };
}

/** Tell the other tabs that the active workout changed here: they re-read it. Nothing when there is no channel. */
export function announceActiveChanged(queryClient: QueryClient): void {
  channels.get(queryClient)?.post({ type: "active-changed" });
}

/**
 * Another tab changed the active workout: the Workouts screen hears it before the re-read starts, so it can say "already
 * finished or removed" if that read finds its workout gone (AC20). The returned function unsubscribes.
 */
export function onActiveChangedElsewhere(queryClient: QueryClient, listener: () => void): () => void {
  let set = listeners.get(queryClient);
  if (!set) listeners.set(queryClient, (set = new Set()));
  set.add(listener);
  return () => void set.delete(listener);
}

export function notifyActiveChangedElsewhere(queryClient: QueryClient): void {
  for (const listener of [...(listeners.get(queryClient) ?? [])]) listener();
}
