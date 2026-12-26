import { vi } from "vitest";

import { outboxKey } from "../storage/clearUserData";
import { memoryStorageAdapter, type StorageAdapter } from "../storage/storage";
import type { OutboxOp } from "../features/workouts/outbox/ops";
import { createOutbox, type OutboxDeps } from "../features/workouts/outbox/outbox";
import { fakeTabBus, queuedTabLocks } from "./tabFakes";

const USER = "u1";
const FILE = outboxKey(USER);

export interface Held {
  method: string;
  resolve: (row: unknown) => void;
  reject: (error: unknown) => void;
}

/** A REST client whose every call waits until the test answers it, in call order (`held`). */
export function heldRest() {
  const held: Held[] = [];
  const hold = (method: string) =>
    vi.fn(
      () =>
        new Promise((resolve, reject) => {
          held.push({ method, resolve, reject });
        }),
    );
  const rest = {
    createSet: hold("createSet"),
    updateSet: hold("updateSet"),
    deleteSet: hold("deleteSet"),
    setExerciseNote: hold("setExerciseNote"),
    putRoundTime: hold("putRoundTime"),
    deleteRoundTime: hold("deleteRoundTime"),
    putResult: hold("putResult"),
    deleteResult: hold("deleteResult"),
    finish: hold("finish"),
    getById: hold("getById"),
  };
  return { rest, held };
}

/**
 * Spec 06.6: outboxes standing for tabs of one user over one storage, sharing a lock manager (granted on the next
 * microtask) and a channel bus. Each has its own held REST client, visibility and online flag, and records what it posts.
 */
export function outboxTabs(options: { storage?: StorageAdapter } = {}) {
  const shared = options.storage ?? memoryStorageAdapter();
  const locks = queuedTabLocks({ autoGrant: true });
  const bus = fakeTabBus();
  const open = (label: string, over: Partial<OutboxDeps> & { online?: boolean } = {}) => {
    const tab = bus.tab(locks.forTab(label), label);
    const { rest, held } = heldRest();
    const visibility = { visible: true };
    const posted: unknown[] = [];
    const channel = tab.tabs.channel(`sin:workouts:${USER}`);
    const spied = { ...channel, post: (m: unknown) => (posted.push(m), channel.post(m)) };
    let online = over.online ?? true;
    const onSynced = vi.fn();
    const onRemoteOutcome = vi.fn();
    const outbox = createOutbox({
      storage: tab.storage(shared),
      rest: rest as unknown as OutboxDeps["rest"],
      userId: USER,
      isOnline: () => online,
      locks: tab.tabs.locks,
      channel: spied,
      externalWrites: tab.externalWrites,
      isVisible: () => visibility.visible,
      onSynced,
      onRemoteOutcome,
      ...over,
    });
    let stop: (() => void) | null = null;
    return {
      label,
      tab,
      outbox,
      rest,
      held,
      posted,
      onSynced,
      onRemoteOutcome,
      start: () => (stop = outbox.start()),
      stop: () => stop?.(),
      setOnline: (value: boolean) => (online = value),
      /** This tab comes to the front or goes to the back (a `visibilitychange` every tab hears; each reads its own). */
      show: (visible: boolean) => {
        visibility.visible = visible;
        document.dispatchEvent(new Event("visibilitychange"));
      },
      types: () => posted.map((m) => (m as { type: string }).type),
    };
  };
  const stored = (): OutboxOp[] => {
    const raw = shared.get(FILE);
    return raw === null ? [] : (JSON.parse(raw) as { ops: OutboxOp[] }).ops;
  };
  return { shared, locks, bus, open, stored };
}

