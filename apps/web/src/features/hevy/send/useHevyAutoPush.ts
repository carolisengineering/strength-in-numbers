import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { buildHevyWorkout, type HevyStatus } from "@sin/core";

import type { ApiClient } from "../../../api/client";
import { useApi } from "../../../auth/useApi";
import { useSession } from "../../../auth/useSession";
import { isHevyAutoPushOn } from "../../../ui/hevyAutoPush";
import { useCatalogStore } from "../../catalog/CatalogProvider";
import type { CatalogStore } from "../../catalog/catalogStore";
import { onWorkoutFinished } from "../../workouts/finishEvents";
import { useWorkoutClient } from "../../workouts/queries";
import type { WorkoutClient } from "../../workouts/workoutClient";
import type { HevyClient } from "../client/hevyClient";
import { hevyReportable, reportHevyError } from "../client/hevyErrors";
import { HEVY_KEYS } from "../keys";
import { hevyMappingQuery } from "../mapping/useHevyMapping";
import { useHevyClient } from "../useHevyClient";
import { hevyStatusQuery } from "../useHevyStatus";
import { rootOfRows } from "./rootOf";
import { hevyLinkQuery } from "./useHevyLink";
import { useSendRunner, type SendReads } from "./useSendToHevy";
import { workoutDetailOnce } from "./workoutDetailOnce";

/**
 * Spec 20.2 AC25–AC29: with "Send each workout to Hevy when I finish it" on, a finished workout is sent through the
 * button's own sequence (`useSendRunner`), create-only, once every exercise is matched. It is silent: every failed check
 * returns, the outcome is never read here (the workout's section shows it), and nothing waits, retries or is stored.
 * Mounted once, in `ProtectedLayout`.
 */

interface Current {
  queryClient: QueryClient;
  api: ApiClient;
  userId: string | null;
  hevy: HevyClient | null;
  workouts: WorkoutClient;
  catalog: CatalogStore;
  runner: ReturnType<typeof useSendRunner>;
}

/** Workouts whose checks are running, so a second listener (or a repeated event) reads nothing twice. */
const checking = new Set<string>();

/** Every read: no retry, and never paused offline to resume after the event. */
const once = { retry: false, networkMode: "always" } as const;

/** A cached success is enough; else read it (anyone but the owner gets a `404`, which rejects). */
async function ensureOwner(c: Current): Promise<void> {
  if (c.queryClient.getQueryData<HevyStatus>(HEVY_KEYS.status(c.userId)) !== undefined) return;
  await c.queryClient.fetchQuery({ ...hevyStatusQuery(c.api, c.userId), ...once });
}

/**
 * AC25's checks, in order; the fresh mapping only if the workout should be sent now, which the run then uses instead
 * of reading it again (minor 263; the run still reads the workout itself, right before its begin). A rejected read is
 * a no that nothing shows; a Hevy-owned read's failure is reported by the Hevy rule (refactor 2 PR 3b §4.4).
 */
async function shouldSend(workoutId: string, read: () => Current): Promise<SendReads | null> {
  // 1. First, so with it off nothing is read at all.
  if (!isHevyAutoPushOn()) return null;
  // 2. A key on this device: the preference outlives logout, the key doesn't, so the next person reads nothing either.
  if (read().hevy === null) return null;
  // 3. Online: offline there is no begin, so no claim shows "Sending to Hevy…" for two minutes.
  if (typeof navigator !== "undefined" && navigator.onLine === false) return null;
  // The workout read's key is the workouts screens' too (the summary reports its failure as load-workout), so a
  // failure there is theirs; only the Hevy-owned reads' are reported here (3b-2 review).
  let hevyRead = true;
  try {
    // 4. The owner gate.
    await ensureOwner(read());
    const c = read();
    // 5. Fresh, and finished.
    hevyRead = false;
    const detail = await c.queryClient.fetchQuery(workoutDetailOnce(c.queryClient, c.workouts, workoutId));
    hevyRead = true;
    if (detail.endedAt === null) return null;
    // 6–7. Every exercise matched (O1: an unmatched one waits for the button).
    const mapping = await c.queryClient.fetchQuery({ ...hevyMappingQuery(c.api), ...once });
    if (!buildHevyWorkout(detail, mapping, { rootOf: rootOfRows(c.catalog.getState().rows) }).ok) return null;
    // 8. Create only: never a workout already linked (or being sent).
    const link = await c.queryClient.fetchQuery({ ...hevyLinkQuery(c.api, workoutId), ...once });
    return link.state === "none" ? { mapping } : null;
  } catch (error) {
    // The section shows server truth; a 404 here is a workout deleted right after the finish. Only what the Hevy rule
    // reports is reported (refactor 2 PR 3b §4.4), through reportHevyError, which marks it: the section's mapping and
    // link reads watch the same keys and would otherwise report the same failure again.
    if (hevyRead && hevyReportable(error)) reportHevyError(error, { source: "hevy-send", op: "auto-push-check" });
    return null;
  }
}

async function autoPush(workoutId: string, read: () => Current): Promise<void> {
  if (checking.has(workoutId)) return;
  checking.add(workoutId);
  try {
    const reads = await shouldSend(workoutId, read);
    if (reads === null) return;
    // D6 / owner answer Q5: if a send lands between the link read and this begin, the run releases instead of updating.
    // The outcome is the section's to show; a throw from the run shows nothing either, and is reported below.
    read()
      .runner(workoutId, { kind: "send" }, { createOnly: true, reads })
      .catch((error: unknown) => {
        // The run reports its own failures; a rejection here is one it didn't (refactor 2 PR 3b §4.4). Nothing surfaces.
        if (hevyReportable(error)) reportHevyError(error, { source: "hevy-send", op: "auto-push-run" });
      });
  } finally {
    checking.delete(workoutId);
  }
}

export function useHevyAutoPush(): void {
  const queryClient = useQueryClient();
  const api = useApi();
  const userId = useSession().user?.id ?? null;
  // `null` without a key; it follows the key store, other tabs included.
  const hevy = useHevyClient();
  const workouts = useWorkoutClient();
  const catalog = useCatalogStore();
  const runner = useSendRunner();
  const current = useRef<Current>({ queryClient, api, userId, hevy, workouts, catalog, runner });
  current.current = { queryClient, api, userId, hevy, workouts, catalog, runner };

  // Subscribed once; the listener reads today's values through the ref.
  useEffect(() => onWorkoutFinished(({ workoutId }) => void autoPush(workoutId, () => current.current)), []);
}

/** The element `ProtectedLayout` mounts. */
export function HevyAutoPush(): null {
  useHevyAutoPush();
  return null;
}

/** Test-only. */
export function resetAutoPushState(): void {
  checking.clear();
}
