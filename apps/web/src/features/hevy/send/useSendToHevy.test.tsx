import { CancelledError, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { API_BASE_URL, ME, makeQueryClient, stubAccountEnv, unstubAccountEnv } from "../../../test/accountHarness";
import { clearHevyKey, setInstantPacing, USER_ID, VALID_KEY } from "../../../test/hevyHarness";
import { fakeHevyLink, fakeHevyWrites, hevyApiHandlers, hevyLinkHandlers, sendFixture, WORKOUT_ID } from "../../../test/hevySendFakes";
import { server } from "../../../test/msw/server";
import { memoryStorageAdapter } from "../../../storage/storage";
import { CatalogProvider } from "../../catalog/CatalogProvider";
import { catalogKey } from "../../catalog/constants";
import { ME_QUERY_KEY } from "../../me/useMe";
import { WorkoutClientContext } from "../../workouts/queries";
import type { WorkoutClient } from "../../workouts/workoutClient";
import { HEVY_KEYS, HEVY_SEND_KEYS } from "../keys";
import { hevyKeyStore } from "../keyStore";
import type { SendOutcome } from "./runSend";
import { sendRegistryFor } from "./sendRegistry";
import { useHevyLink } from "./useHevyLink";
import { setSendSleepForTests, useSendRunner, useSendToHevy } from "./useSendToHevy";
import { auth } from "../../../test/authStub";
import { observability } from "../../../test/observabilityStub";
import { quiet } from "../../../test/quiet";

const STATUS_OK = http.get(`${API_BASE_URL}/v1/hevy/status`, () => HttpResponse.json({ enabled: true, pairCount: 2, linkCount: 0, recordsStale: false }));

function setup(opts: { status?: boolean } = {}) {
  const { detail, mapping } = sendFixture();
  const link = fakeHevyLink({ detailOf: (id) => (id === WORKOUT_ID ? detail : null) });
  const hevy = fakeHevyWrites();
  let releaseCreate: () => void = () => {};
  let holdCreate: Promise<void> | null = null;
  const holdNextCreate = () => {
    holdCreate = new Promise<void>((resolve) => (releaseCreate = resolve));
  };
  server.use(
    ...(opts.status === false ? [] : [STATUS_OK]),
    http.get(`${API_BASE_URL}/v1/hevy/mapping`, () => HttpResponse.json(mapping)),
    ...hevyLinkHandlers(link),
    ...hevyApiHandlers(hevy, { hold: (op) => (op === "create" ? holdCreate ?? undefined : undefined) }),
  );
  const queryClient = makeQueryClient();
  queryClient.setQueryData(ME_QUERY_KEY, ME);
  const workouts = { getById: async () => detail } as unknown as WorkoutClient;
  const storage = memoryStorageAdapter({ [catalogKey(USER_ID)]: JSON.stringify({ version: 1, rows: [], syncToken: "1.100" }) });
  const wrapper = ({ children }: { children: ReactNode }) => {
    const router = createMemoryRouter([{ path: "/", element: <>{children}</> }]);
    return (
      <QueryClientProvider client={queryClient}>
        <CatalogProvider userId={USER_ID} storage={storage}>
          <WorkoutClientContext.Provider value={workouts}>
            <RouterProvider router={router} />
          </WorkoutClientContext.Provider>
        </CatalogProvider>
      </QueryClientProvider>
    );
  };
  return { link, hevy, queryClient, wrapper, holdNextCreate, release: () => releaseCreate() };
}

const linkRequests = (link: ReturnType<typeof fakeHevyLink>, method: string) => link.log.filter((r) => r.method === method);

beforeEach(() => {
  stubAccountEnv();
  auth.state.getAccessTokenSilently = vi.fn().mockResolvedValue("test-token");
  setInstantPacing();
  setSendSleepForTests(async () => {});
  hevyKeyStore.set(USER_ID, VALID_KEY, { remember: true });
  server.use(http.get(`${API_BASE_URL}/v1/exercises`, () => HttpResponse.json({ exercises: [], syncToken: "1.100" })));
});
afterEach(() => {
  clearHevyKey();
  unstubAccountEnv();
});

describe("20.2 AC2 — link query options", () => {
  it("staleTime 0, no retry, refetch on every mount; the owner's link reads", async () => {
    const s = setup();
    const { result } = renderHook(() => useHevyLink(WORKOUT_ID), { wrapper: s.wrapper });
    await waitFor(() => expect(result.current.data?.state).toBe("none"));
    const options = s.queryClient.getQueryCache().find({ queryKey: HEVY_SEND_KEYS.link(WORKOUT_ID) })!.options;
    expect(options).toMatchObject({ staleTime: 0, retry: false, refetchOnMount: "always" });
  });

  it("with the default 404 status (not the owner), no link request is made", async () => {
    const s = setup({ status: false });
    const { result } = renderHook(() => useHevyLink(WORKOUT_ID), { wrapper: s.wrapper });
    await quiet();
    expect(result.current.fetchStatus).toBe("idle");
    expect(linkRequests(s.link, "GET")).toEqual([]);
  });
});

describe("20.2 AC5 — one run per workout", () => {
  it("two hooks starting in the same tick make one begin and one Hevy POST, and share the outcome", async () => {
    const s = setup();
    s.holdNextCreate();
    const a = renderHook(() => useSendToHevy(WORKOUT_ID), { wrapper: s.wrapper });
    const b = renderHook(() => useSendToHevy(WORKOUT_ID), { wrapper: s.wrapper });
    let pa!: Promise<unknown>;
    let pb!: Promise<unknown>;
    act(() => {
      pa = a.result.current.run({ kind: "send" });
      pb = b.result.current.run({ kind: "send" });
    });
    await waitFor(() => expect(a.result.current.pending && b.result.current.pending).toBe(true));
    s.release();
    const [oa, ob] = await Promise.all([pa, pb]);
    expect(oa).toEqual(ob);
    expect(oa).toMatchObject({ kind: "done" });
    expect(linkRequests(s.link, "POST")).toHaveLength(1);
    expect(s.hevy.writes()).toHaveLength(1);
    const mutation = s.queryClient.getMutationCache().find({ mutationKey: HEVY_SEND_KEYS.send(WORKOUT_ID) })!;
    expect(mutation.options).toMatchObject({ networkMode: "always", retry: false });
  });
});

describe("20.2 AC17 — settle refetches the link", () => {
  it("after done, the link query reads sent without a remount", async () => {
    const s = setup();
    const { result } = renderHook(() => ({ link: useHevyLink(WORKOUT_ID), send: useSendToHevy(WORKOUT_ID) }), { wrapper: s.wrapper });
    await waitFor(() => expect(result.current.link.data?.state).toBe("none"));
    await act(async () => void (await result.current.send.run({ kind: "send" })));
    await waitFor(() => expect(result.current.link.data?.state).toBe("sent"));
    expect(result.current.send.landed).toMatchObject({ outcome: { kind: "done" }, base: "sent" });
  });
});

describe("20.2 Review Focus 1 — leaving mid-send", () => {
  it("an unmount between begin and the Hevy reply still completes once and invalidates the link", async () => {
    const s = setup();
    s.holdNextCreate();
    const view = renderHook(() => useSendToHevy(WORKOUT_ID), { wrapper: s.wrapper });
    let p!: Promise<unknown>;
    act(() => {
      p = view.result.current.run({ kind: "send" });
    });
    await waitFor(() => expect(linkRequests(s.link, "POST")).toHaveLength(1));
    view.unmount();
    s.release();
    await expect(p).resolves.toMatchObject({ kind: "done" });
    expect(linkRequests(s.link, "PUT")).toHaveLength(1);
    await waitFor(() => expect(s.queryClient.getQueryState(HEVY_SEND_KEYS.link(WORKOUT_ID))?.isInvalidated ?? true).toBe(true));
    expect(s.link.read(WORKOUT_ID).state).toBe("sent");
  });
});

describe("#451 — busy from the moment a send starts", () => {
  it("a run started through useSendRunner, as auto-push starts one, makes the section busy at once (#451)", async () => {
    const s = setup();
    s.holdNextCreate();
    const view = renderHook(() => ({ section: useSendToHevy(WORKOUT_ID), runner: useSendRunner() }), { wrapper: s.wrapper });
    let p!: Promise<unknown>;
    act(() => {
      p = view.result.current.runner(WORKOUT_ID, { kind: "send" }, { createOnly: true });
    });
    // No waitFor: right after the synchronous act, before TanStack's notify batch reaches useIsMutating.
    expect(view.result.current.section.pending).toBe(true);
    s.release();
    await p;
    await waitFor(() => expect(view.result.current.section.pending).toBe(false));
  });

  it("Review Focus 5: a section mounted while a run is going reads busy on its first render (#451)", async () => {
    const s = setup();
    s.holdNextCreate();
    const starter = renderHook(() => useSendRunner(), { wrapper: s.wrapper });
    let p!: Promise<unknown>;
    act(() => {
      p = starter.result.current(WORKOUT_ID, { kind: "send" }, { createOnly: true });
    });
    const section = renderHook(() => useSendToHevy(WORKOUT_ID), { wrapper: s.wrapper });
    expect(section.result.current.pending).toBe(true);
    s.release();
    await p;
    await waitFor(() => expect(section.result.current.pending).toBe(false));
  });
});

/**
 * Minor 1014: the refresh of `queryKey` rejects once (no MSW reply can: `invalidateQueries` swallows a failed refetch).
 * Returns whether it has fired, so a test can't pass with the spy never matching.
 */
function rejectRefreshOnce(
  queryClient: ReturnType<typeof setup>["queryClient"],
  queryKey: readonly unknown[],
  reason: unknown = new Error("refresh failed"),
): () => boolean {
  const original = queryClient.invalidateQueries.bind(queryClient);
  const key = JSON.stringify(queryKey);
  let rejected = false;
  vi.spyOn(queryClient, "invalidateQueries").mockImplementation(((filters?: { queryKey?: unknown }, options?: unknown) => {
    if (!rejected && JSON.stringify(filters?.queryKey) === key) {
      rejected = true;
      return Promise.reject(reason);
    }
    return original(filters as Parameters<typeof original>[0], options as Parameters<typeof original>[1]);
  }) as typeof queryClient.invalidateQueries);
  return () => rejected;
}

describe("minor 1014 — a link refresh that rejects still records the outcome (#454)", () => {
  it("minor 1014: the run resolves done, landed holds it on the cached link's state, and busy ends", async () => {
    const s = setup();
    const { result } = renderHook(() => ({ link: useHevyLink(WORKOUT_ID), send: useSendToHevy(WORKOUT_ID) }), { wrapper: s.wrapper });
    await waitFor(() => expect(result.current.link.data?.state).toBe("none"));
    const fired = rejectRefreshOnce(s.queryClient, HEVY_SEND_KEYS.link(WORKOUT_ID));
    let outcome: unknown;
    await act(async () => void (outcome = await result.current.send.run({ kind: "send" })));
    expect(fired()).toBe(true);
    expect(outcome).toMatchObject({ kind: "done" });
    // The refresh was skipped, so the cached link still reads the state from before the send.
    expect(result.current.send.landed).toMatchObject({ outcome: { kind: "done" }, base: "none" });
    expect(result.current.send.pending).toBe(false);
  });

  it("Review Focus 2: with no link cached, the run still resolves and busy ends; landed stays null", async () => {
    const s = setup();
    const { result } = renderHook(() => useSendToHevy(WORKOUT_ID), { wrapper: s.wrapper });
    const fired = rejectRefreshOnce(s.queryClient, HEVY_SEND_KEYS.link(WORKOUT_ID));
    let outcome: unknown;
    await act(async () => void (outcome = await result.current.run({ kind: "send" })));
    expect(fired()).toBe(true);
    expect(outcome).toMatchObject({ kind: "done" });
    expect(result.current.landed).toBeNull();
    expect(result.current.pending).toBe(false);
  });

  it("final review: a status refresh that rejects still lets the link refresh land before the outcome is recorded", async () => {
    const s = setup();
    const { result } = renderHook(() => ({ link: useHevyLink(WORKOUT_ID), send: useSendToHevy(WORKOUT_ID) }), { wrapper: s.wrapper });
    await waitFor(() => expect(result.current.link.data?.state).toBe("none"));
    const fired = rejectRefreshOnce(s.queryClient, HEVY_KEYS.statusAll);
    let outcome: unknown;
    await act(async () => void (outcome = await result.current.send.run({ kind: "send" })));
    expect(fired()).toBe(true);
    expect(outcome).toMatchObject({ kind: "done" });
    expect(result.current.send.landed).toMatchObject({ outcome: { kind: "done" }, base: "sent" });
    expect(result.current.send.pending).toBe(false);
  });
});

describe("minor 1152 — a refresh that rejects after a send is reported", () => {
  it("minor 1152: one report, the thrown error under hevy-send and op send-refresh; the outcome still lands", async () => {
    const s = setup();
    const { result } = renderHook(() => ({ link: useHevyLink(WORKOUT_ID), send: useSendToHevy(WORKOUT_ID) }), { wrapper: s.wrapper });
    await waitFor(() => expect(result.current.link.data?.state).toBe("none"));
    const fired = rejectRefreshOnce(s.queryClient, HEVY_SEND_KEYS.link(WORKOUT_ID));
    let outcome: unknown;
    await act(async () => void (outcome = await result.current.send.run({ kind: "send" })));
    expect(fired()).toBe(true);
    expect(outcome).toMatchObject({ kind: "done" });
    expect(result.current.send.landed).toMatchObject({ outcome: { kind: "done" }, base: "none" });
    expect(result.current.send.pending).toBe(false);
    expect(observability.reportError.mock.calls).toEqual([
      // Refactor 2 PR 3a §3.4: the error itself under the sheet's own source (was a HevyAppFault under hevy-app).
      [expect.any(Error), { source: "hevy-send", op: "send-refresh" }],
    ]);
  });

  it("Review Focus 3: a canceled refresh is not reported, and the run still lands", async () => {
    const s = setup();
    const { result } = renderHook(() => ({ link: useHevyLink(WORKOUT_ID), send: useSendToHevy(WORKOUT_ID) }), { wrapper: s.wrapper });
    await waitFor(() => expect(result.current.link.data?.state).toBe("none"));
    const fired = rejectRefreshOnce(s.queryClient, HEVY_SEND_KEYS.link(WORKOUT_ID), new CancelledError());
    let outcome: unknown;
    await act(async () => void (outcome = await result.current.send.run({ kind: "send" })));
    expect(fired()).toBe(true);
    expect(outcome).toMatchObject({ kind: "done" });
    expect(observability.reportError).not.toHaveBeenCalled();
  });
});

/** Minor 1116: every render's `{ pending, landed }` across one held send, from the first busy render on. */
async function rendersAcrossASend(s: ReturnType<typeof setup>) {
  const renders: { pending: boolean; landed: unknown }[] = [];
  const { result } = renderHook(
    () => {
      const link = useHevyLink(WORKOUT_ID);
      const send = useSendToHevy(WORKOUT_ID);
      renders.push({ pending: send.pending, landed: send.landed });
      return { link, send };
    },
    { wrapper: s.wrapper },
  );
  await waitFor(() => expect(result.current.link.data?.state).toBe("none"));
  s.holdNextCreate();
  let p!: Promise<unknown>;
  act(() => {
    p = result.current.send.run({ kind: "send" });
  });
  await act(async () => {
    s.release();
    await p;
  });
  await waitFor(() => expect(result.current.send.pending).toBe(false));
  const start = renders.findIndex((r) => r.pending);
  return { renders, start };
}

describe("minor 1116 — the outcome is recorded before busy ends", () => {
  it("minor 1116: no render after the start is not busy with nothing landed", async () => {
    const s = setup();
    const { renders, start } = await rendersAcrossASend(s);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(renders.slice(start).filter((r) => !r.pending && r.landed === null)).toEqual([]);
    expect(renders.at(-1)!.landed).toMatchObject({ outcome: { kind: "done" } });
  });

  it("Review Focus 4: a send Hevy refuses records its outcome before busy ends too", async () => {
    const s = setup();
    s.hevy.fail("create", "400");
    const { renders, start } = await rendersAcrossASend(s);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(renders.slice(start).filter((r) => !r.pending && r.landed === null)).toEqual([]);
    expect(renders.at(-1)!.landed).toMatchObject({ outcome: { kind: "failed" } });
  });
});

describe("minor 1117 — the registry alone makes a section busy", () => {
  it("minor 1117: a run joined straight on the registry, with no mutation, reads busy at mount and not busy after", async () => {
    const s = setup();
    let resolve: (o: SendOutcome) => void = () => {};
    const promise = new Promise<SendOutcome>((r) => (resolve = r));
    const p = sendRegistryFor(s.queryClient).join(WORKOUT_ID, () => promise);
    const { result } = renderHook(() => useSendToHevy(WORKOUT_ID), { wrapper: s.wrapper });
    expect(result.current.pending).toBe(true);
    expect(s.queryClient.isMutating()).toBe(0);
    await act(async () => {
      resolve({ kind: "failed", reason: "bad_key" });
      await p;
    });
    expect(result.current.pending).toBe(false);
  });
});
