import type {
  CreateSet,
  SetEntry,
  SetSectionResult,
  UpdateSet,
  UpdatedWorkout,
  WorkoutDetail,
  WorkoutExercise,
  WorkoutSection,
} from "@sin/core";
import { ApiError, newRequestId } from "../../../api";
import { reportError } from "../../../observability/reportError";
import type { StorageOp } from "../../../observability/reportSources";
import { track } from "../../../observability/track";
import { LEGACY_OUTBOX_FILE, outboxKey } from "../../../storage/clearUserData";
import { watchExternalWrites, type StorageAdapter } from "../../../storage/storage";
import { defaultTabs, type TabChannel, type TabLocks } from "../../../storage/tabs";
import { StoredFile } from "../../../storage/storedFile";
import type { SendOptions, WorkoutClient } from "../workoutClient";
import { backoffMs, classify, failureOf, lostSession } from "./classify";
import {
  combine,
  isFinishOp,
  isSectionOp,
  isSetOp,
  newOp,
  OutboxOpSchema,
  parseOutboxFile,
  sameTarget,
  type CreateOp,
  type FinishMeta,
  type FinishOp,
  type IdMap,
  type NoteOp,
  type OpFailure,
  type OpTarget,
  type OutboxOp,
  type SectionOp,
  type UnknownOp,
} from "./ops";
import { finishOpOf, waitingFinishOf } from "./finish";
import { parseTabMessage, type TabMessage, type TabOutcome } from "./tabMessages";
import { withDeadline } from "../withDeadline";

// Minor 625: the key is spelled once, beside the prefix logout reads; re-exported for the outbox's tests.
export { outboxKey } from "../../../storage/clearUserData";
type ParsedOutbox = NonNullable<ReturnType<typeof parseOutboxFile>>;
/** What a write stores: the known ops with the unknown ones put back in place; the parse's `skipped` count never reaches the file. */
type OutboxFileBody = { v: 1; userId: string; ops: readonly unknown[]; idMap: IdMap };
/** Spec 06.6 §6.1: the queue as stored, which every change is a function of. */
interface StoredQueue {
  readonly ops: readonly OutboxOp[];
  readonly idMap: IdMap;
  readonly unknown: readonly UnknownOp[];
}
/** One mutation, recorded by the tab that made it and applied to the freshest stored copy under the write lock. */
type Change = (queue: StoredQueue) => StoredQueue;
/** Spec 06.6 AC9: a write that has waited this long for its lock takes it (a tab froze holding it). */
export const WRITE_STALL_MS = 1000;
/** Spec 06.6 AC13: a sender that hasn't answered a hand-off this long is taken from (it froze or closed mid-send). */
export const HANDOFF_MS = 2000;
/** Spec 06.7 AC5: a send that has not answered by now is a network failure (retried with the backoff). */
export const SEND_TIMEOUT_MS = 20_000;
/** An op that takes longer than this from enqueue to the server is tracked (`set_sync_delayed`). */
const DELAYED_MS = 2000;

/** An update / delete whose set's create never synced: there is no server id to send it to. */
class UnresolvedTarget extends Error {}

/** A REST method a timer entry or a finish needs; a client without it is a wiring mistake (a set-only test stub). */
function need<F>(method: F | undefined): F {
  if (method === undefined) throw new Error("outbox: the REST client lacks a timer-entry or finish method");
  return method;
}

/** Spec 06.7 AC3: how a finish left the queue by success. `ours` = our earlier reply was lost; `elsewhere` = another device finished it. */
export type FinishSyncResult =
  | { outcome: "landed"; updated: UpdatedWorkout }
  | { outcome: "ours" | "elsewhere"; detail: WorkoutDetail };

export interface OutboxState {
  readonly ops: readonly OutboxOp[];
  readonly idMap: IdMap;
  readonly online: boolean;
  /** Another tab wrote the outbox: this one has stopped sending and saving (AC19). */
  readonly conflict: boolean;
  /**
   * Spec 06.7 AC10: "saved on this phone" is true. False once a storage read or write threw (this store stops writing)
   * or while `conflict` is true; true for an outbox that has never had to write.
   */
  readonly durable: boolean;
}

export interface OutboxDeps {
  storage: StorageAdapter;
  /** The timer-entry methods (Spec 10.7) are optional so a set-only stub still types; the provider passes them all. */
  rest: Pick<WorkoutClient, "createSet" | "updateSet" | "deleteSet" | "setExerciseNote"> &
    Partial<Pick<WorkoutClient, "putRoundTime" | "deleteRoundTime" | "putResult" | "deleteResult" | "finish" | "getById">>;
  userId: string;
  isOnline?: () => boolean;
  random?: () => number;
  newId?: () => string;
  /**
   * The live workout's id, `null` when there is none, `undefined` when not known. While the oldest op belongs to
   * another workout and is backing off, the live workout's ops may go first (deferred minor 6).
   */
  activeWorkoutId?: () => string | null | undefined;
  /** An op reached the server. `row` is the server's row for a create / update, `null` for a delete. */
  onSynced?: (op: OutboxOp, row: SetEntry | null) => void;
  /** A note op reached the server: `exercise` is the server's row, `null` for the 404 "done" path (Spec 10.3 AC12). A note never calls `onSynced`. */
  onNoteSynced?: (op: NoteOp, exercise: WorkoutExercise | null) => void;
  /**
   * Spec 10.7 AC37: a timer entry reached the server. `section` is the server's section for a `PUT`; `null` with
   * `gone: false` for a `204` clear, `null` with `gone: true` for the `404` "done" path. It never calls `onSynced`.
   */
  onSectionSynced?: (op: SectionOp, section: WorkoutSection | null, gone: boolean) => void;
  /**
   * An op became `failed` (called once, for the op the server answered; dependents fail with it). Never for a finish:
   * a refused finish is `onFinishFailed`'s, and the type says so (minor 624).
   */
  onFailed?: (op: Exclude<OutboxOp, FinishOp>, error: unknown) => void;
  /** Spec 06.7 AC3, AC14: a finish left the queue by success; called before any `whenFinishSettles` waiter resolves. */
  onFinishSynced?: (op: FinishOp, result: FinishSyncResult) => void;
  /**
   * Spec 06.7 AC2, AC12: a finish op became `failed`, by its own answer or blocked by an earlier failed op of its
   * workout (`failure.blockedBy`); `error` is what failed it (`null` when the blocking op failed before a reload).
   */
  onFinishFailed?: (op: FinishOp, error: unknown) => void;
  /** Ops removed by the lifter (Discard), so the screen can drop what it showed for them. */
  onDiscarded?: (ops: readonly OutboxOp[]) => void;
  /**
   * Spec 06.6 AC18: another tab's outcome (it sent the op, or discarded it), heard after this tab reloaded the file. The
   * provider runs only the cache writes for it: never a report, a `track` or the Hevy event, which the acting tab ran.
   */
  onRemoteOutcome?: (outcome: TabOutcome) => void;
  /** Spec 06.6 AC21: another tab's write was reloaded; the provider lays its pending ops over the cached workout. */
  onExternalWrite?: () => void;
  /**
   * Spec 06.6: the cross-tab seams. Left out, they come from `storage/tabs.ts` (the browser's, or what a test installed);
   * `null` (either one) is the fallback: 06.2's guard, which freezes this tab when another one writes (§6.7).
   */
  locks?: TabLocks | null;
  channel?: TabChannel | null;
  /** Another tab's write to a key (the `storage` event). Defaults to `watchExternalWrites`. */
  externalWrites?: (key: string, onWrite: () => void) => () => void;
  /** Whether this tab is in front. Defaults to `document.visibilityState`; two-tab tests give each tab its own. */
  isVisible?: () => boolean;
}

interface SetWriteTarget {
  workoutId: string;
  workoutExerciseId: string;
}

interface SectionWriteTarget {
  workoutId: string;
  sectionId: string;
}

export interface Outbox {
  getState(): OutboxState;
  subscribe(listener: () => void): () => void;
  /**
   * The `enqueue*` writes return `false` when refused: the workout has a waiting finish (Spec 06.7 AC2, minor 613), so
   * nothing was queued and the caller must not show it as saved.
   */
  enqueueCreate(input: SetWriteTarget & { body: CreateSet & { clientGeneratedId: string } }): boolean;
  enqueueUpdate(input: SetWriteTarget & { target: OpTarget; body: UpdateSet }): boolean;
  enqueueDelete(input: SetWriteTarget & { target: OpTarget }): boolean;
  /** Spec 10.3: queue one exercise's note (`null` clears it). Newer text replaces a never-sent op for the same exercise. */
  enqueueNote(input: SetWriteTarget & { body: { notes: string | null } }): boolean;
  /** Spec 10.7 AC34: queue one round's final time (`null` clears it). AC35 decides whether it replaces the last op. */
  enqueueRound(input: SectionWriteTarget & { round: number; body: { seconds: number | null } }): boolean;
  /** Spec 10.7 AC34: queue the section's result (`null` clears it). */
  enqueueResult(input: SectionWriteTarget & { body: SetSectionResult | null }): boolean;
  /**
   * Spec 06.7 AC2: queue the workout's finish and return its op id. An op that doesn't fit `OutboxOpSchema` throws (a
   * programming error, minor 614): written, it would fail the whole file on the next load. A queued or sending finish of the workout is kept
   * (its id is returned); a failed one is replaced by a fresh op. It sends once no other op of its workout is queued.
   */
  enqueueFinish(input: { workoutId: string; body: FinishOp["body"]; meta: FinishMeta }): string;
  /** Spec 06.7 §6.3: `landed` once the finish op left by success, `pending` at `ms`, on a failure, or for an unknown op. Never cancels the send. */
  whenFinishSettles(opId: string, ms: number): Promise<"landed" | "pending">;
  /** How an op should name the set the screen shows as `setId` (a client key until its create syncs). */
  targetFor(setId: string): OpTarget;
  discard(opId: string): void;
  discardFailed(workoutId: string): void;
  /**
   * The gone path (Spec 18.0 AC25): keep every op of `activeWorkoutId` and the queued / sending ops of
   * other workouts (the server applies them to a finished workout, or 404s them for a deleted one);
   * remove failed ops of other workouts and every id-map entry no remaining op needs. No callback.
   */
  settle(activeWorkoutId: string | null): void;
  /** Remove every op and id-map entry of one workout (an own delete or discard). No callback. */
  dropWorkout(workoutId: string): void;
  /**
   * BL-35: the lifter removed this exercise and the server confirmed it. Every queued or failed op of it (creates,
   * updates, deletes, its note) is removed and reported once through `onDiscarded`; one that is sending is remembered
   * for the page load, so its `404` is done rather than failed. The id map is left alone (`settle` prunes it).
   */
  dropExercise(workoutExerciseId: string): void;
  retryNow(): void;
  /** Attach the online / visibility / cross-tab listeners and drain. Returns `stop`. */
  start(): () => void;
  /**
   * Spec 06.6 AC6: resolves once every change made before the call is stored (or a write threw, and `durable` is false).
   */
  whenStored(): Promise<void>;
  /** Spec 06.6 AC11: this tab holds the sender lock, so it is the one that sends. Always true in the fallback. */
  isSender(): boolean;
  /** Spec 06.6 AC12: ask the sender to hand over (it answers, finishes the op in flight, then lets go); a sender drains. */
  requestSending(): void;
  drain(options?: { force?: boolean }): Promise<void>;
}

export type TestableOutbox = Outbox & {
  /** Test-only: replace the op list as if a drain had moved it. Never called by app code. */
  __setForTests(ops: readonly OutboxOp[]): void;
  /** Test-only (minor 619): how many finish ops have a waiter set. */
  __finishWaitersForTests(): number;
};

const EMPTY: StoredQueue = { ops: [], idMap: {}, unknown: [] };

/**
 * The known ops with the unknown ones put back at their places (Spec 06.6 AC7): each after the last known op that came
 * before it and is still queued (at the start when none is), and after the unknown ops before it, so landing an op
 * ahead of it never moves it behind ops queued after it.
 */
function withUnknown(queue: StoredQueue): unknown[] {
  const out: unknown[] = [...queue.ops];
  const known = new Set<unknown>(queue.ops);
  let floor = 0;
  for (const { raw, after } of [...queue.unknown].sort((a, b) => a.index - b.index)) {
    let at = 0;
    for (let i = out.length - 1; i >= 0; i -= 1) {
      const o = out[i];
      if (known.has(o) && after.includes((o as OutboxOp).id)) {
        at = i + 1;
        break;
      }
    }
    at = Math.max(at, floor);
    out.splice(at, 0, raw);
    floor = at + 1;
  }
  return out;
}

/** What a reload and a takeover do to a loaded queue: a `sending` op goes back to the queue, attempted; a lost sign-in's failure is retried. */
function resetLoaded(now: number): Change {
  return (q) => ({
    ...q,
    ops: q.ops.map((op) => (op.status === "sending" ? { ...op, status: "queued" as const, attempted: true } : requeueLost(op, now))),
  });
}
const needsReset = (q: StoredQueue) => q.ops.some((op) => op.status === "sending" || (op.status === "failed" && lostSession(op.failure)));

/**
 * Minor 633 (code review): an op that failed on a lost sign-in goes back to the queue on load and on Retry now. Nothing
 * else would send it, and a finish of its workout waits behind it (`sendable`), so leaving it failed would strand the
 * finish. Every other failure stays failed for the lifter to see (Spec 06.2 AC5).
 */
function requeueLost(op: OutboxOp, now: number): OutboxOp {
  if (op.status !== "failed" || !lostSession(op.failure)) return op;
  const requeued = { ...op, status: "queued" as const, attempted: true, nextAttemptAt: now };
  delete requeued.failure;
  return requeued as OutboxOp;
}

/**
 * The persisted queue of set writes (Spec 06.2 §6). React-free: the provider wires it to TanStack
 * Query; tests drive it with `memoryStorageAdapter()`, a stub REST client and fake timers.
 */
export function createOutbox(deps: OutboxDeps): TestableOutbox {
  const { storage, rest, userId } = deps;
  const isOnline = deps.isOnline ?? (() => typeof navigator === "undefined" || navigator.onLine !== false);
  const random = deps.random ?? Math.random;
  const newId = deps.newId ?? (() => crypto.randomUUID());
  // Spec 06.6: with both seams, this tab shares the stored queue with the others; without either, 06.2's guard (§6.7).
  const tabs = deps.locks === undefined || deps.channel === undefined ? defaultTabs() : null;
  const locks = deps.locks !== undefined ? deps.locks : (tabs?.locks ?? null);
  const channel = deps.channel !== undefined ? deps.channel : (tabs?.channel(`sin:workouts:${userId}`) ?? null);
  const shared = locks !== null && channel !== null;
  const externalWrites = deps.externalWrites ?? (shared ? tabs?.externalWrites : undefined) ?? watchExternalWrites;
  const writeLock = `sin:outbox-write:${userId}`;

  const listeners = new Set<() => void>();
  let storageOk = true;
  let draining = false;
  /** Minor 618: Retry now was tapped during a send; if that send goes back to the queue, it goes again at once. */
  let retryRequested = false;
  /** Set when the flag was spent: the drain loop's next attempt is forced, even offline, as Retry now's is. */
  let retryForced = false;
  let stopped = true;
  const isVisible = deps.isVisible ?? (() => typeof document === "undefined" || document.visibilityState === "visible");
  // Spec 06.6 §6.2: the sender lock. `epoch` moves whenever this tab starts or stops holding it, so a send whose answer
  // arrives after a steal knows it no longer owns the op.
  const senderLock = `sin:outbox-sender:${userId}`;
  let holder = false;
  let epoch = 0;
  let releaseSender: (() => void) | null = null;
  let releasing = false;
  let senderRequested = false;
  let handoffTimer: ReturnType<typeof setTimeout> | null = null;
  /** The latest sender-lock request of this tab; a grant of an older one (replaced by a steal) lets go at once. */
  let requestToken = 0;
  const clearHandoff = () => {
    if (handoffTimer !== null) clearTimeout(handoffTimer);
    handoffTimer = null;
  };
  const post = (message: TabMessage) => {
    if (shared && !stopped) channel.post(message);
  };
  /**
   * BL-35, #412: every exercise removed here, for the page load: an op of it still sending, or one queued by a Log tap
   * on the card before the remove's re-read lands, answers `404` as done (`classify`). Ids are UUIDs, so the set stays
   * small. After a reload, the provider's landed-read sweep covers a failed one (`watchLandedReads`).
   */
  const removedExercises = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  let storageReported = false;
  // A read that threw: the file can't be followed, and it is never written over blind.
  let readBlocked = false;
  const reportStorage = (error: unknown, op: StorageOp) => {
    storageOk = false;
    if (op === "read") readBlocked = true;
    if (storageReported) return;
    storageReported = true;
    reportError(error, { source: "workout-storage", op });
  };

  const key = outboxKey(userId);
  const ownFile = new StoredFile<ParsedOutbox, OutboxFileBody>(storage, key, parseOutboxFile);
  const legacyFile = new StoredFile<ParsedOutbox, OutboxFileBody>(storage, LEGACY_OUTBOX_FILE, parseOutboxFile);

  let reportedUnreadable = false;
  let reportedSkipped = false;
  /** Read and parse one file: `"absent"`, or `"bad"` when unreadable (reported, and the unreadable value removed: nobody can use it). */
  function readFile(file: StoredFile<ParsedOutbox, OutboxFileBody>): ParsedOutbox | "absent" | "bad" {
    const read = file.read();
    if (read.kind === "blocked") {
      reportStorage(read.error, "read");
      return "bad";
    }
    if (read.kind === "absent") return "absent";
    if (read.kind === "unreadable") {
      // The read tried to remove it; a remove that threw is not reported: the value is not read again in this page view.
      // Refactor 2 PR 3a final review: the description drops the message, so the reason tells the two reads apart.
      // Spec 06.6 AC7: every write re-reads now, so it is said once per page load.
      if (!reportedUnreadable) reportError(new Error("unreadable outbox"), { source: "workout-storage", op: "read", reason: "unreadable" });
      reportedUnreadable = true;
      return "bad";
    }
    // Spec 10.7 AC66: ops of a kind this bundle doesn't know are left out of the queue, but kept for every write (Spec
    // 06.6 AC7); said once per page load, statically — never their contents or how many.
    if (read.value.skipped > 0 && !reportedSkipped) {
      reportedSkipped = true;
      reportError(new Error("outbox ops of an unknown kind skipped"), { source: "workout-storage", op: "read", reason: "unknown-ops-skipped" });
    }
    return read.value;
  }

  /** The stored queue as read: this user's ops only, every status as stored (Spec 06.6 AC3: a reload resets nothing). */
  const storedOf = (parsed: ParsedOutbox): StoredQueue => ({
    ops: parsed.ops.filter((op) => op.userId === userId),
    idMap: parsed.idMap,
    unknown: parsed.unknown,
  });

  /** The per-user file as it is now; unreadable, absent or another user's reads as empty. */
  function readStored(): StoredQueue {
    // A file another tab wrote that this bundle can't read (a newer bundle's op) is never removed or written over.
    if (shared && unreadableNow()) {
      cannotRead();
      return lastStored;
    }
    const own = readFile(ownFile);
    if (own === "bad" || own === "absent" || own.userId !== userId) return EMPTY;
    return storedOf(own);
  }

  /**
   * Spec 06.7 AC8: the per-user file; if absent, a legacy file of this user is adopted (written to the per-user key,
   * then removed; a failed write leaves it). Another user's legacy file is left alone. An existing per-user file wins
   * and nothing merges. A corrupt file drops that key only.
   */
  function load(): StoredQueue {
    const own = readFile(ownFile);
    if (own === "bad") return EMPTY;
    if (own !== "absent") return own.userId === userId ? storedOf(own) : EMPTY;
    const legacy = readFile(legacyFile);
    if (legacy === "bad" || legacy === "absent" || legacy.userId !== userId) return EMPTY;
    const adopted = storedOf(legacy);
    if (legacy.ops.length > 0 || Object.keys(legacy.idMap).length > 0) {
      const written = ownFile.write({ v: 1, userId, ops: withUnknown(adopted), idMap: legacy.idMap });
      if (!written.ok) {
        reportStorage(written.error, "write");
        return adopted;
      }
    }
    const dropped = legacyFile.write(null);
    if (!dropped.ok) reportStorage(dropped.error, "remove");
    return adopted;
  }

  // Spec 06.6 §6.1: what this tab last saw stored, and its own changes not stored yet. Memory (`state.ops` / `idMap`) is
  // always the one with the other applied on top, so a change shows at once.
  /** The file's text as this tab last read or wrote it: unchanged, nobody else wrote, and `lastStored` is still the copy. */
  const rawOwn = (): string | null => {
    try {
      return storage.get(key);
    } catch {
      return null;
    }
  };
  let lastStored: StoredQueue = load();
  let lastRaw = rawOwn();
  // A write the storage took but didn't keep (logout's `blockUserDataWrites` makes a set a silent no-op): the file no
  // longer follows this tab, so memory stays the copy, as in 06.2, and another tab's write is no longer reloaded.
  let writesDropped = false;
  const fileIsCopy = () => storageOk && !state.conflict && !writesDropped;
  /**
   * Whether this tab still reads and writes the file. Shared, a write the storage refused doesn't stop it: the tab keeps
   * following the other tabs, and its own changes wait in `unstored` until a write takes them.
   */
  const followsFile = () => (shared ? !readBlocked && !state.conflict && !writesDropped : fileIsCopy());

  /** Whether the stored file is there but this bundle can't parse it. */
  function unreadableNow(): boolean {
    const raw = rawOwn();
    if (raw === null) return false;
    try {
      return parseOutboxFile(JSON.parse(raw)) === null;
    } catch {
      return true;
    }
  }

  /**
   * A shared file this bundle can't read: stop writing it and stop sending (the 06.2 fallback's notice asks for a
   * reload, which loads the bundle that wrote it). Its changes stay in memory.
   */
  function cannotRead(): void {
    if (state.conflict) return;
    if (!reportedUnreadable) reportError(new Error("unreadable outbox"), { source: "workout-storage", op: "read", reason: "unreadable" });
    reportedUnreadable = true;
    clearTimer();
    clearHandoff();
    set({ conflict: true });
    letGo();
  }
  let pending: Change[] = [];
  /** Shared: changes a refused write didn't store, laid over every stored copy until a write takes them (minor). */
  let unstored: Change[] = [];
  // As 06.2's load did: a `sending` op goes back to the queue (written with the next change). Shared, only the takeover
  // does that (Spec 06.6 §6.2): a tab built while another sends shows the op as sending.
  if (!shared && needsReset(lastStored)) pending.push(resetLoaded(Date.now()));
  const view = (): StoredQueue => [...unstored, ...pending].reduce((q, fn) => fn(q), lastStored);
  const initial = view();
  let state: OutboxState = { ops: initial.ops, idMap: initial.idMap, online: isOnline(), conflict: false, durable: storageOk };

  function notify(): void {
    const durable = storageOk && !state.conflict;
    if (durable !== state.durable) state = { ...state, durable };
    for (const listener of listeners) listener();
  }

  /** A change to what this tab knows that isn't the queue (`online`, `conflict`). */
  function set(next: Partial<Pick<OutboxState, "online" | "conflict">>): void {
    state = { ...state, ...next };
    notify();
  }

  function refresh(): void {
    const next = view();
    state = { ...state, ops: next.ops, idMap: next.idMap };
  }

  /** Another tab wrote, or this one took over: the file is the stored copy again, with this tab's waiting changes on top. */
  function reloadFromFile(): void {
    if (!followsFile()) return;
    lastRaw = rawOwn();
    lastStored = readStored();
    refresh();
    notify();
  }

  /** Record a change, show it, and store it (at once without the seams; under the write lock with them). */
  function change(fn: Change): void {
    pending.push(fn);
    refresh();
    scheduleWrite();
    notify();
  }

  let writeWaiters: (() => void)[] = [];
  /**
   * Apply the pending changes to the freshest stored copy and write it. Synchronous, so a frozen tab can't sit on the
   * lock mid-write. Storage that failed, or a conflict (the fallback), keeps the changes in memory only, as 06.2 did.
   */
  function commit(): void {
    if (pending.length > 0) {
      const batch = [...unstored, ...pending];
      pending = [];
      unstored = [];
      const wasDurable = state.durable;
      // Nobody wrote since this tab last did: its own copy is the stored one (and keeps its objects' key order).
      const raw = followsFile() ? rawOwn() : lastRaw;
      const outside = raw !== lastRaw;
      const fresh = outside ? readStored() : lastStored;
      const next = batch.reduce((q, fn) => fn(q), fresh);
      let refused = false;
      if (followsFile()) {
        const empty = next.ops.length === 0 && Object.keys(next.idMap).length === 0 && next.unknown.length === 0;
        const body = empty ? null : ({ v: 1, userId, ops: withUnknown(next), idMap: next.idMap } satisfies OutboxFileBody);
        const written = ownFile.write(body);
        if (!written.ok) reportStorage(written.error, "write");
        const text = body === null ? null : JSON.stringify(body);
        lastRaw = rawOwn();
        if (written.ok && lastRaw !== text) writesDropped = true;
        refused = shared && !written.ok;
        // Shared, a later write that the storage takes (a file, not a remove) stores the waiting changes again.
        if (shared && written.ok && body !== null && !writesDropped && !readBlocked) storageOk = true;
      }
      if (refused) unstored = batch;
      lastStored = refused ? fresh : next;
      refresh();
      // A write another tab made that this tab hadn't heard of yet is in memory now, or the write failed: say so.
      if (outside || wasDurable !== (storageOk && !state.conflict)) notify();
      // The write failed: the change is in this tab's memory only, so a tab that doesn't send asks to (drain does).
      if (shared && wasDurable && !storageOk) void drain();
    }
    const waiting = writeWaiters;
    writeWaiters = [];
    for (const resolve of waiting) resolve();
  }

  let writeRequested = false;
  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  function clearStall(): void {
    if (stallTimer !== null) clearTimeout(stallTimer);
    stallTimer = null;
  }
  /** Ask for the write lock once for every change made before it's granted (Spec 06.6 §6.1); steal it after `WRITE_STALL_MS` (AC9). */
  function scheduleWrite(steal = false): void {
    if (!shared) {
      commit();
      return;
    }
    if (writeRequested && !steal) return;
    writeRequested = true;
    let granted = false;
    locks
      .request(writeLock, steal ? { steal: true } : {}, () => {
        granted = true;
        clearStall();
        writeRequested = false;
        commit();
      })
      .catch(() => {
        // Stolen from, or refused: changes still waiting ask again.
        if (pending.length > 0 && !writeRequested) scheduleWrite();
      });
    if (granted) return;
    clearStall();
    stallTimer = setTimeout(() => {
      stallTimer = null;
      if (writeRequested) scheduleWrite(true);
    }, WRITE_STALL_MS);
  }

  const without = (id: string): Change => (q) => ({ ...q, ops: q.ops.filter((o) => o.id !== id) });

  const opBase = (input: SetWriteTarget) =>
    newOp({ id: newId(), workoutId: input.workoutId, workoutExerciseId: input.workoutExerciseId, userId }, Date.now());

  /** A timer entry's common fields: on a section, with no exercise (Spec 10.7 AC34). */
  const sectionOpBase = (input: SectionWriteTarget) =>
    newOp({ id: newId(), workoutId: input.workoutId, sectionId: input.sectionId, userId }, Date.now());

  /** Spec 06.7 AC2: the workout has a finish that may still send (queued or sending). */
  const finishPending = (workoutId: string) => waitingFinishOf(workoutId, state.ops) !== undefined;
  /** Spec 06.7 AC6: the workout has a finish op in the queue, in any status. */
  const hasFinish = (workoutId: string) => finishOpOf(state.ops, workoutId) !== undefined;

  let refusedReported = false;
  function enqueue(op: OutboxOp): boolean {
    if (finishPending(op.workoutId)) {
      // Spec 06.7 AC2: nothing joins a workout that is finishing; the screens never offer it, so this is a defensive
      // refusal, said to the caller (minor 613) and reported once.
      if (!refusedReported) {
        refusedReported = true;
        reportError(new Error("outbox write refused: the workout is finishing"), { source: "workout-outbox", op: "enqueue-refused" });
      }
      return false;
    }
    change((q) => ({ ...q, ops: combine(q.ops, op) }));
    void drain();
    return true;
  }

  // Spec 06.7 §6.3: who waits for which finish, and the finishes that landed in this page load.
  // Spec 06.6 AC8: keyed by workout, not op: two tabs' taps of one workout store one finish op, and the tab whose op
  // wasn't kept still waits on the one that was.
  const finishWaiters = new Map<string, Set<(result: "landed" | "pending") => void>>();
  const landedFinishes = new Set<string>();
  /** The workout of every finish op id this tab handed out, kept or not. */
  const finishWorkouts = new Map<string, string>();
  function settleFinish(workoutId: string, result: "landed" | "pending"): void {
    const waiting = finishWaiters.get(workoutId);
    if (!waiting) return;
    finishWaiters.delete(workoutId);
    for (const resolve of waiting) resolve(result);
  }

  /** Spec 06.6 AC18: tell the other tabs once the change behind the outcome is stored, so their reload already has it. */
  function announce(message: TabOutcome): void {
    if (!shared || stopped) return;
    void whenStoredNow().then(() => post(message));
  }

  function remove(predicate: (op: OutboxOp) => boolean): OutboxOp[] {
    const removed = state.ops.filter(predicate);
    if (removed.length > 0) change((q) => ({ ...q, ops: q.ops.filter((o) => !predicate(o)) }));
    return removed;
  }

  // ---- draining ----------------------------------------------------------------------------------

  function clearTimer(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function schedule(ms: number): void {
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      void drain();
    }, ms);
  }

  function patchOp(id: string, patch: Partial<OutboxOp>): void {
    change((q) => ({ ...q, ops: q.ops.map((o) => (o.id === id ? ({ ...o, ...patch } as OutboxOp) : o)) }));
  }

  function resolveSetId(target: OpTarget): string | null {
    if ("setId" in target) return target.setId;
    return state.idMap[target.clientGeneratedId]?.setId ?? null;
  }

  async function call(op: Exclude<OutboxOp, FinishOp>, options: SendOptions): Promise<SetEntry | WorkoutExercise | WorkoutSection | null> {
    if (op.kind === "note") return rest.setExerciseNote(op.workoutExerciseId, op.body.notes, options);
    if (op.kind === "create") return rest.createSet(op.workoutExerciseId, op.body, options);
    // Spec 10.7 AC37: a timer entry is a keyed set or clear on its section; a clear answers 204.
    if (op.kind === "round") {
      if (op.body.seconds !== null) return need(rest.putRoundTime)(op.sectionId, op.round, op.body.seconds, options);
      await need(rest.deleteRoundTime)(op.sectionId, op.round, options);
      return null;
    }
    if (op.kind === "result") {
      if (op.body !== null) return need(rest.putResult)(op.sectionId, op.body, options);
      await need(rest.deleteResult)(op.sectionId, options);
      return null;
    }
    const id = resolveSetId(op.target);
    if (id === null) throw new UnresolvedTarget();
    if (op.kind === "update") return rest.updateSet(id, op.body, options);
    await rest.deleteSet(id, options);
    return null;
  }

  /**
   * Spec 06.7 AC5: one attempt with a deadline. The signal aborts the request at `SEND_TIMEOUT_MS`, and the race ends
   * the attempt even when something ignores the signal (a hung token fetch). The race settles once, so a reply that
   * arrives after the deadline is never seen: the op is already back in the queue and its replay is safe (06.2's key).
   */
  async function attempt<T>(run: (options: SendOptions) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    return await withDeadline(
      () => run({ signal: controller.signal }),
      SEND_TIMEOUT_MS,
      () => {
        controller.abort();
        // Minor 622 (won't fix): a fresh id, not the sent one; nothing surfaces it. Carry the sent id through before showing it.
        throw ApiError.network(newRequestId(), new Error("outbox send timed out"));
      },
    );
  }

  /** As `landFinish` does (minor 626): the cloud has the op whatever its synced callback did, so a throw there is reported, never a failed send (refactor 2 F §2.3). */
  function callback(run: () => void): void {
    try {
      run();
    } catch (error) {
      reportError(error, { source: "workout-outbox", op: "synced-callback" });
    }
  }

  function succeed(op: Exclude<OutboxOp, FinishOp>, result: SetEntry | WorkoutExercise | WorkoutSection | null, gone = false): void {
    if (isSectionOp(op)) {
      // A timer entry needs no id mapping and emits no set_* event; the provider writes the section into the cache.
      change(without(op.id));
      callback(() => deps.onSectionSynced?.(op, result as WorkoutSection | null, gone));
      announce({ type: "section-synced", op, section: result as WorkoutSection | null, gone });
      return;
    }
    if (op.kind === "note") {
      // A note needs no id mapping and emits no set_* event (D13); the provider writes the server's copy into the cache.
      change(without(op.id));
      callback(() => deps.onNoteSynced?.(op, result as WorkoutExercise | null));
      announce({ type: "note-synced", op, exercise: result as WorkoutExercise | null });
      return;
    }
    const row = result as SetEntry | null;
    change((q) => ({
      ...q,
      ops: q.ops.filter((o) => o.id !== op.id),
      idMap: op.kind === "create" && row ? { ...q.idMap, [op.target.clientGeneratedId]: { setId: row.id, workoutId: op.workoutId } } : q.idMap,
    }));
    const ms = Date.now() - op.enqueuedAt;
    if (ms > DELAYED_MS) track("set_sync_delayed", { ms });
    callback(() => deps.onSynced?.(op, row));
    announce({ type: "synced", op, row });
  }

  /** Spec 06.7 AC3: the finish left by success. No set_* event (AC12); the provider's landing effects run before any waiter. */
  function landFinish(op: FinishOp, result: FinishSyncResult): void {
    // Minor 629: a finish dropped or discarded mid-send was thrown away by the lifter: its late success runs no landing
    // (no Hevy event, no landed line, no caches for a workout they discarded).
    if (!state.ops.some((o) => o.id === op.id)) {
      settleFinish(op.workoutId, "pending");
      return;
    }
    change(without(op.id));
    landedFinishes.add(op.workoutId);
    try {
      deps.onFinishSynced?.(op, result);
    } catch (error) {
      // Minor 626: the cloud has it whatever the landing effects did; a throw must not strand the tap or the queue.
      reportError(error, { source: "workout-outbox", op: "finish-landing" });
    } finally {
      settleFinish(op.workoutId, "landed");
      announce({ type: "finish-synced", op, result });
    }
  }

  /** A finish failed: said once, by its own event (AC12), never as a set failure or through `onFailed`. */
  function finishFailed(op: FinishOp, failure: OpFailure, error: unknown): void {
    track("workout_finish_failed", { status: failure.blockedBy === undefined ? failure.status : 0 });
    deps.onFinishFailed?.(op, error);
    settleFinish(op.workoutId, "pending");
    announce({ type: "finish-failed", op });
  }

  /**
   * Spec 06.7 AC2: a finish whose workout has a failed op can't go without it (that would drop a write the lifter
   * believes is saved): it fails too, with the same failure and `blockedBy` naming the op. An op that failed on a lost
   * sign-in doesn't count (minor 633): the finish stays queued behind it, and `sendable` keeps it waiting.
   */
  function blockFinishes(error: unknown): void {
    const { blocked } = blockedIn(state.ops);
    if (blocked.length === 0) return;
    change((q) => ({ ...q, ops: blockedIn(q.ops).ops }));
    for (const op of blocked) finishFailed(op, op.failure!, error);
  }

  /** The ops with every finish blocked by a failed op of its workout failed too, and those finishes. */
  function blockedIn(all: readonly OutboxOp[]): { ops: OutboxOp[]; blocked: FinishOp[] } {
    const blocked: FinishOp[] = [];
    const ops = all.map((o) => {
      if (!isFinishOp(o) || o.status === "failed") return o;
      const root = all.find((r) => !isFinishOp(r) && r.workoutId === o.workoutId && r.status === "failed" && !lostSession(r.failure));
      if (!root) return o;
      // `failure` is optional in the file: a failed op without one must still block, or the finish would wait forever.
      const failure = root.failure ?? { status: 0, type: "unknown", requestId: null };
      const next: FinishOp = { ...o, status: "failed", failure: { ...failure, blockedBy: root.id } };
      blocked.push(next);
      return next;
    });
    return { ops, blocked };
  }

  /**
   * Fail `op`, plus every later op that cannot succeed without it: ops of a create that failed, and —
   * on `409 workout-finished` — every later op of that workout (AC4, AC17). A finish of the workout fails with it,
   * blocked (Spec 06.7 AC2).
   */
  function fail(op: OutboxOp, failure: OpFailure, error: unknown): void {
    const index = state.ops.findIndex((o) => o.id === op.id);
    // Minor 616: a finish dropped or discarded mid-send is gone; its late refusal has no one left to tell.
    if (index === -1 && isFinishOp(op)) {
      settleFinish(op.workoutId, "pending");
      return;
    }
    // Rollback-only since 07.4 (Spec 18.0 AC26): no op can meet `workout-finished` unless the API is rolled back.
    const finished = !isFinishOp(op) && failure.status === 409 && failure.type === "workout-finished";
    const key = op.kind === "create" ? op.target : null;
    const failing = new Set<string>([op.id]);
    state.ops.forEach((o, i) => {
      if (i <= index || isFinishOp(o)) return;
      if (finished && o.workoutId === op.workoutId) failing.add(o.id);
      if (key !== null && isSetOp(o) && sameTarget(o.target, key)) failing.add(o.id);
    });
    change((q) => ({ ...q, ops: q.ops.map((o) => (failing.has(o.id) ? ({ ...o, status: "failed", failure } as OutboxOp) : o)) }));
    if (isFinishOp(op)) {
      finishFailed(op, failure, error);
      return;
    }
    const setFailures = state.ops.filter((o) => failing.has(o.id) && o.kind !== "note").length;
    for (let i = 0; i < setFailures; i += 1) track("set_sync_failed", { status: failure.status });
    deps.onFailed?.(op, error);
    announce({ type: "failed", op: state.ops.find((o) => o.id === op.id) ?? op });
    blockFinishes(error);
  }

  /** Back to the queue with 06.2's backoff, never sooner than the server's Retry-After (Spec 05.2 AC14). */
  function retryLater(op: OutboxOp, attempts: number, error: unknown): void {
    const floor = error instanceof ApiError ? (error.retryAfterMs ?? 0) : 0;
    // Minor 618: Retry now was tapped while this op was sending; it goes again at once, as the tap asked, unless the
    // server's answer asked for a wait the lifter never saw (Spec 05.2 AC14).
    if (retryRequested && floor === 0) {
      retryRequested = false;
      retryForced = true;
      patchOp(op.id, { status: "queued", nextAttemptAt: Date.now() });
      return;
    }
    retryRequested = false;
    patchOp(op.id, { status: "queued", nextAttemptAt: Date.now() + Math.max(backoffMs(attempts, random), floor) });
  }

  /**
   * Spec 06.7 AC3: the finish `PATCH`, then on `409 workout-finished` a read of the workout (with the same deadline):
   * not ended → fail; ended at our `endedAt` (to the millisecond) → `ours`; at another → `elsewhere`. A read that
   * can be retried retries the finish; any other read failure (a `404`: the workout is gone) fails it.
   */
  async function sendFinish(op: FinishOp, attempts: number, mine: number): Promise<void> {
    let conflict: unknown;
    try {
      const updated = await attempt((options) => need(rest.finish)(op.workoutId, op.body, options));
      if (epoch !== mine) return;
      landFinish(op, { outcome: "landed", updated });
      return;
    } catch (error) {
      if (epoch !== mine) return;
      const verdict = classify("finish", error);
      if (verdict === "retry") return retryLater(op, attempts, error);
      if (verdict !== "reconcile") return fail(op, failureOf(error), error);
      conflict = error;
    }
    let read: WorkoutDetail;
    try {
      read = await attempt((options) => need(rest.getById)(op.workoutId, options));
    } catch (error) {
      if (epoch !== mine) return;
      if (classify("finish", error) === "retry") return retryLater(op, attempts, error);
      return fail(op, failureOf(error), error);
    }
    if (epoch !== mine) return;
    if (read.endedAt === null) return fail(op, failureOf(conflict), conflict);
    const ours = Date.parse(read.endedAt) === Date.parse(op.body.endedAt);
    landFinish(op, { outcome: ours ? "ours" : "elsewhere", detail: read });
  }

  async function send(picked: OutboxOp): Promise<void> {
    const attempts = picked.attempts + 1;
    const mine = epoch;
    patchOp(picked.id, { status: "sending", attempted: true, attempts });
    // Spec 06.6 AC5: the request goes only once its `sending` mark is stored, and only if this tab still sends it.
    if (pending.length > 0) await whenStoredNow();
    // The op as stored, not as picked: another tab's edit may have been folded into it before the mark landed.
    const op = state.ops.find((o) => o.id === picked.id && o.status === "sending");
    if (epoch !== mine || op === undefined) return;
    if (isFinishOp(op)) return sendFinish(op, attempts, mine);
    let result: Awaited<ReturnType<typeof call>>;
    try {
      result = await attempt((options) => call(op, options));
    } catch (error) {
      // AC13: stolen while it was on its way; the new sender sends it again and the server absorbs the repeat.
      if (epoch !== mine) return;
      const exerciseRemoved = "workoutExerciseId" in op && removedExercises.has(op.workoutExerciseId);
      if (error instanceof UnresolvedTarget) {
        // #412: a follow-up of a create that ended done with no row (its exercise was removed here) has nothing to land on.
        if (exerciseRemoved) succeed(op, null, true);
        else fail(op, { status: 0, type: "unresolved", requestId: null }, error);
        return;
      }
      const verdict = classify(op.kind, error, { finishWaiting: hasFinish(op.workoutId), exerciseRemoved });
      if (verdict === "done") succeed(op, null, true);
      else if (verdict === "retry") retryLater(op, attempts, error);
      else fail(op, failureOf(error), error);
      return;
    }
    if (epoch !== mine) return;
    succeed(op, result);
  }

  /**
   * Spec 06.7 AC2: an op that may go now. A finish may go only when no other op of its workout is left in the queue,
   * which also keeps the live-workout shortcut below from picking it ahead of its own sets.
   */
  const sendable = (o: OutboxOp) =>
    o.status !== "failed" && (!isFinishOp(o) || !state.ops.some((other) => other.id !== o.id && other.workoutId === o.workoutId));

  /**
   * The op to send next: the oldest (AC4), except that while it belongs to another workout and is backing off,
   * the live workout's oldest op may go first (deferred minor 6) — each workout's own ops stay in order, and
   * nothing is failed for it. `wait` is how long until the chosen op may go.
   */
  function nextOp(): { op: OutboxOp; wait: number } | null {
    const queue = state.ops.filter(sendable);
    const head = queue[0];
    if (!head) return null;
    const now = Date.now();
    const headWait = head.nextAttemptAt - now;
    const active = deps.activeWorkoutId?.();
    if (headWait <= 0 || !active || head.workoutId === active) return { op: head, wait: headWait };
    const live = queue.find((o) => o.workoutId === active);
    if (!live) return { op: head, wait: headWait };
    const liveWait = live.nextAttemptAt - now;
    return liveWait < headWait ? { op: live, wait: liveWait } : { op: head, wait: headWait };
  }

  /** One loop, one op in flight, oldest first (AC4). `force` makes one attempt even offline (Retry now). */
  async function drain({ force = false }: { force?: boolean } = {}): Promise<void> {
    if (draining || stopped || state.conflict) return;
    // Spec 06.6 AC11: only the sender sends.
    if (shared && (!holder || releasing)) {
      // Storage that refused this tab's write leaves its ops in its memory only: no other tab can send them.
      if (!holder && !storageOk && state.ops.length > 0) requestSending();
      return;
    }
    draining = true;
    let forced = force;
    try {
      blockFinishes(null);
      for (;;) {
        const next = nextOp();
        if (!next) return;
        const { op, wait } = next;
        if (!forced && !isOnline()) return;
        if (!forced && wait > 0) {
          schedule(wait);
          return;
        }
        forced = false;
        await send(op);
        // AC12: a hand-off waits only for the op in flight; a steal ends this loop.
        if (releasing || !holder) return;
        // Minor 618: the flag belongs to the send it was tapped during, whatever its outcome.
        retryRequested = false;
        if (retryForced) {
          retryForced = false;
          forced = true;
        }
      }
    } finally {
      draining = false;
      // Minor 707: a send that throws (a listener) skips the clears above; the flags still belong only to it.
      retryRequested = false;
      retryForced = false;
      if (releasing) letGo();
    }
  }

  // ---- the sender lock (Spec 06.6 §6.2) -----------------------------------------------------------

  /** Wait in line for the sender lock (every started tab keeps one request waiting); `steal` takes it at once. */
  function askForSenderLock(steal = false): void {
    if (!shared || stopped || holder || state.conflict) return;
    if (senderRequested && !steal) return;
    senderRequested = true;
    const token = ++requestToken;
    locks
      .request(senderLock, steal ? { steal: true } : {}, () => {
        // A request this tab has since replaced lets go at once, so its place in line can't take a later hand-off.
        if (stopped || token !== requestToken) return;
        senderRequested = false;
        return new Promise<void>((resolve) => {
          holder = true;
          epoch += 1;
          releaseSender = resolve;
          releasing = false;
          clearHandoff();
          takeOver();
        });
      })
      .catch(() => {
        if (token !== requestToken) return;
        // Stolen from this tab (or refused): what it was sending is the new sender's now.
        senderRequested = false;
        if (holder) {
          holder = false;
          epoch += 1;
          releaseSender = null;
          releasing = false;
          clearTimer();
        }
        reloadFromFile();
        askForSenderLock();
      });
  }

  /** The takeover: the file as stored, then every `sending` op back in the queue, attempted (only here, AC14). */
  function takeOver(): void {
    reloadFromFile();
    if (needsReset(view())) change(resetLoaded(Date.now()));
    void drain();
  }

  /** Release the sender lock after a hand-off or on stop, and (still started) wait in line again. */
  function letGo(): void {
    if (!holder) return;
    holder = false;
    releasing = false;
    epoch += 1;
    clearTimer();
    const release = releaseSender;
    releaseSender = null;
    release?.();
    askForSenderLock();
  }

  function requestSending(): void {
    if (!shared) {
      void drain();
      return;
    }
    if (holder) {
      void drain();
      return;
    }
    if (stopped || handoffTimer !== null) return;
    askForSenderLock();
    post({ type: "handoff" });
    // AC13: no answer means the sender froze or closed mid-send; take the lock.
    handoffTimer = setTimeout(() => {
      handoffTimer = null;
      if (!holder && !stopped) askForSenderLock(true);
    }, HANDOFF_MS);
  }

  /**
   * An answered ask still owes this tab the lock: the sender may freeze before it lets go, or a tab ahead in line may
   * take it. Once a send could have ended, a tab still in front and still not sending asks again.
   */
  function awaitHandoff(): void {
    clearHandoff();
    handoffTimer = setTimeout(() => {
      handoffTimer = null;
      if (!holder && !stopped && isVisible()) requestSending();
    }, SEND_TIMEOUT_MS + HANDOFF_MS);
  }

  function hear(value: unknown): void {
    const message = parseTabMessage(value);
    if (message === null) return;
    switch (message.type) {
      case "handoff":
        if (!holder) return;
        post({ type: "handoff-ack" });
        releasing = true;
        if (!draining) letGo();
        return;
      case "handoff-ack":
        if (handoffTimer !== null) awaitHandoff();
        return;
      case "tab-opened":
        if (holder && !isVisible()) post({ type: "sender-hidden" });
        return;
      case "sender-hidden":
        if (!holder && isVisible()) requestSending();
        return;
      case "retry":
        if (holder) retryNowHere();
        return;
      case "exercise-removed":
        removedExercises.add(message.workoutExerciseId);
        return;
      case "active-changed":
        return;
      default:
        hearOutcome(message);
    }
  }

  /** AC18: the file already has the change (it was announced after its write); then the caches, then this tab's waiters. */
  function hearOutcome(message: TabOutcome): void {
    reloadFromFile();
    try {
      deps.onRemoteOutcome?.(message);
    } catch (error) {
      reportError(error, { source: "workout-outbox", op: "remote-outcome" });
    }
    if (message.type === "finish-synced") {
      landedFinishes.add(message.op.workoutId);
      settleFinish(message.op.workoutId, "landed");
    } else if (message.type === "finish-failed") {
      settleFinish(message.op.workoutId, "pending");
    }
  }

  function whenStoredNow(): Promise<void> {
    if (pending.length === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      writeWaiters.push(resolve);
      if (!writeRequested) scheduleWrite();
    });
  }

  function retryNowHere(): void {
    if (draining) retryRequested = true;
    clearTimer();
    const now = Date.now();
    change((q) => ({ ...q, ops: q.ops.map((o) => (o.status === "queued" ? { ...o, nextAttemptAt: now } : requeueLost(o, now))) }));
    void drain({ force: true });
  }

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    enqueueCreate: (input) =>
      enqueue({ ...opBase(input), kind: "create", target: { clientGeneratedId: input.body.clientGeneratedId }, body: input.body }),
    enqueueUpdate: (input) => enqueue({ ...opBase(input), kind: "update", target: input.target, body: input.body }),
    enqueueDelete: (input) => enqueue({ ...opBase(input), kind: "delete", target: input.target, body: null }),
    enqueueNote: (input) => enqueue({ ...opBase(input), kind: "note", body: input.body }),
    enqueueRound: (input) => enqueue({ ...sectionOpBase(input), kind: "round", round: input.round, body: input.body }),
    enqueueResult: (input) => enqueue({ ...sectionOpBase(input), kind: "result", body: input.body }),
    enqueueFinish: (input) => {
      const existing = finishOpOf(state.ops, input.workoutId);
      if (existing && existing.status !== "failed") {
        finishWorkouts.set(existing.id, input.workoutId);
        return existing.id;
      }
      const op: FinishOp = {
        ...newOp({ id: newId(), workoutId: input.workoutId, userId }, Date.now()),
        kind: "finish",
        body: input.body,
        meta: input.meta,
      };
      OutboxOpSchema.parse(op); // minor 614: throws before anything is written
      finishWorkouts.set(op.id, input.workoutId);
      // A failed finish is replaced: the new op goes to the end of the queue, after everything else of the workout. On the
      // stored copy (Spec 06.6 AC8), a finish another tab stored first is kept, and this one isn't added.
      change((q) => {
        const stored = finishOpOf(q.ops, input.workoutId);
        if (stored && stored.status !== "failed") return q;
        return { ...q, ops: [...q.ops.filter((o) => o.id !== stored?.id), op] };
      });
      blockFinishes(null);
      void drain();
      return op.id;
    },
    whenFinishSettles: (opId, ms) => {
      const workoutId = finishWorkouts.get(opId) ?? state.ops.find((o) => o.id === opId && isFinishOp(o))?.workoutId;
      if (workoutId === undefined) return Promise.resolve("pending");
      if (landedFinishes.has(workoutId)) return Promise.resolve("landed");
      // AC8: whichever tab's op was kept, it is the workout's finish this waits on.
      const op = finishOpOf(state.ops, workoutId);
      if (!op || op.status === "failed") return Promise.resolve("pending");
      return new Promise((resolve) => {
        let waiting = finishWaiters.get(workoutId);
        if (!waiting) finishWaiters.set(workoutId, (waiting = new Set()));
        const done = (result: "landed" | "pending") => {
          clearTimeout(timeout);
          waiting.delete(done);
          // Minor 619: the last waiter to go takes the op's entry with it (a timeout, not only a settle).
          if (waiting.size === 0 && finishWaiters.get(workoutId) === waiting) finishWaiters.delete(workoutId);
          resolve(result);
        };
        const timeout = setTimeout(() => done("pending"), ms);
        waiting.add(done);
      });
    },
    targetFor: (setId) => {
      const mapped = state.idMap[setId];
      if (mapped) return { setId: mapped.setId };
      if (state.ops.some((op) => op.kind === "create" && op.target.clientGeneratedId === setId)) {
        return { clientGeneratedId: setId };
      }
      return { setId };
    },
    discard: (opId) => {
      let op = state.ops.find((o) => o.id === opId);
      if (!op) return;
      // A follow-up of a create that failed too: discarding it means discarding that set — the create
      // and every follow-up (final review I2), or the row would stay with one "Couldn't save" left.
      // Only a set op has a target: a note or a timer entry has none (Spec 10.7 AC39).
      const target = isSetOp(op) ? op.target : null;
      const root = target ? state.ops.find((o) => o.kind === "create" && o.status === "failed" && sameTarget(o.target, target)) : undefined;
      if (op.status === "failed" && root) op = root;
      const chosen = op;
      const key = chosen.kind === "create" ? chosen.target : null;
      const removed = remove((o) => o.id === chosen.id || (key !== null && isSetOp(o) && sameTarget(o.target, key)));
      deps.onDiscarded?.(removed);
      if (removed.length > 0) announce({ type: "discarded", ops: removed });
    },
    discardFailed: (workoutId) => {
      // A failed create takes its follow-ups with it, queued or not (code review #2): without the
      // create they can never resolve to a server id.
      const failedCreates = state.ops.filter((o): o is CreateOp => o.workoutId === workoutId && o.kind === "create" && o.status === "failed");
      const removed = remove(
        (o) =>
          (o.workoutId === workoutId && o.status === "failed") ||
          (isSetOp(o) && failedCreates.some((c) => sameTarget(o.target, c.target))),
      );
      if (removed.length > 0) {
        deps.onDiscarded?.(removed);
        announce({ type: "discarded", ops: removed });
      }
    },
    settle: (activeWorkoutId) => {
      // Spec 06.7 AC7: a workout with a finish op (any status) keeps every op and id-map entry; only landing,
      // dropWorkout or its Discard take them away.
      const settled = (q: StoredQueue): StoredQueue => {
        const finishing = new Set(q.ops.filter(isFinishOp).map((o) => o.workoutId));
        const keep = (workoutId: string) => workoutId === activeWorkoutId || finishing.has(workoutId);
        const ops = q.ops.filter((o) => keep(o.workoutId) || o.status !== "failed");
        const targeted = new Set(ops.flatMap((o) => (isSetOp(o) && "clientGeneratedId" in o.target ? [o.target.clientGeneratedId] : [])));
        const idMap = Object.fromEntries(Object.entries(q.idMap).filter(([key, e]) => keep(e.workoutId) || targeted.has(key)));
        return { ...q, ops, idMap };
      };
      const next = settled(view());
      if (next.ops.length !== state.ops.length || Object.keys(next.idMap).length !== Object.keys(state.idMap).length) change(settled);
    },
    dropWorkout: (workoutId) => {
      const dropped = (q: StoredQueue): StoredQueue => ({
        ...q,
        ops: q.ops.filter((o) => o.workoutId !== workoutId),
        idMap: Object.fromEntries(Object.entries(q.idMap).filter(([, e]) => e.workoutId !== workoutId)),
      });
      const next = dropped(view());
      if (next.ops.length !== state.ops.length || Object.keys(next.idMap).length !== Object.keys(state.idMap).length) change(dropped);
    },
    dropExercise: (workoutExerciseId) => {
      const ofIt = (o: OutboxOp) => "workoutExerciseId" in o && o.workoutExerciseId === workoutExerciseId;
      removedExercises.add(workoutExerciseId);
      // Spec 06.6 AC17: the sender may be another tab; its late 404 for this exercise is done too.
      post({ type: "exercise-removed", workoutExerciseId });
      const removed = remove((o) => ofIt(o) && o.status !== "sending");
      if (removed.length > 0) {
        deps.onDiscarded?.(removed);
        announce({ type: "discarded", ops: removed });
      }
    },
    retryNow: () => {
      // Spec 06.6 AC16: a tab that doesn't send asks the sender, which runs the forced attempt.
      if (shared && !holder) {
        post({ type: "retry" });
        return;
      }
      retryNowHere();
    },
    start: () => {
      stopped = false;
      const onOnline = () => {
        set({ online: true });
        void drain();
      };
      const onOffline = () => set({ online: false });
      const onVisible = () => {
        // Spec 06.6 AC12: the tab in front sends; a sender going to the back says so, so a tab in front can ask.
        if (isVisible()) requestSending();
        else if (holder) post({ type: "sender-hidden" });
      };
      window.addEventListener("online", onOnline);
      window.addEventListener("offline", onOffline);
      document.addEventListener("visibilitychange", onVisible);
      // Spec 06.6: another tab's write is followed (§6.1); in the fallback it freezes this tab, as 06.2 §6.8 did.
      const unwatch = externalWrites(key, () => {
        if (shared) {
          reloadFromFile();
          try {
            deps.onExternalWrite?.();
          } catch (error) {
            reportError(error, { source: "workout-outbox", op: "remote-outcome" });
          }
          // AC11: another tab's op is the sender's to send.
          if (holder) void drain();
          return;
        }
        clearTimer();
        set({ conflict: true });
      });
      // Spec 06.6 AC10: a change not stored yet when the page goes is written at once, without the lock.
      const onPageHide = () => {
        if (pending.length > 0) commit();
      };
      window.addEventListener("pagehide", onPageHide);
      const unhear = shared ? channel.subscribe(hear) : () => {};
      if (shared) {
        // Another tab may have written between this outbox's construction and now, before it listened.
        reloadFromFile();
        askForSenderLock();
        post({ type: "tab-opened" });
      } else void drain();
      return () => {
        // AC14: a closing sender lets go at once; the next tab in line takes over and re-sends what was on its way.
        stopped = true;
        letGo();
        unhear();
        clearHandoff();
        clearTimer();
        unwatch();
        clearStall();
        window.removeEventListener("pagehide", onPageHide);
        window.removeEventListener("online", onOnline);
        window.removeEventListener("offline", onOffline);
        document.removeEventListener("visibilitychange", onVisible);
      };
    },
    drain,
    whenStored: whenStoredNow,
    isSender: () => !shared || holder,
    requestSending,
    __setForTests: (ops) => change((q) => ({ ...q, ops })),
    __finishWaitersForTests: () => finishWaiters.size,
  };
}
