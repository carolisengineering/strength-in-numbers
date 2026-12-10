import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import type { Routine } from "@sin/core";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "../../api";
import { observability } from "../../test/observabilityStub";
import { pushA } from "../../test/routineFixtures";
import { makeRoutine, routineId } from "../../test/workoutFixtures";
import { deferred, makeQueryClient } from "../../test/workoutHarness";
import { ROUTINE_KEYS } from "./queries";
import { draftFromRoutine } from "./routineDraft";
import { useRoutineSave, type RoutineSaveInput } from "./useRoutineSave";
import { validateDraft } from "./validateDraft";

const OTHER = makeRoutine({ id: routineId(2), name: "Pull A" });
const notFound = () => new ApiError({ status: 404, type: "https://x/problems/not-found", title: "nf", requestId: "r" });

function setup(over: Partial<RoutineSaveInput> = {}) {
  const queryClient = makeQueryClient();
  queryClient.setQueryData(ROUTINE_KEYS.list, [pushA, OTHER]);
  queryClient.setQueryData(ROUTINE_KEYS.detail(pushA.id), pushA);
  const draft = draftFromRoutine(pushA);
  const input: RoutineSaveInput = {
    draft,
    validation: validateDraft(draft, { exerciseState: () => "active" }),
    dispatch: vi.fn(),
    routineId: pushA.id,
    prepare: undefined,
    write: vi.fn().mockResolvedValue({ id: pushA.id }),
    writing: false,
    onSaved: vi.fn(),
    onSavedFallback: vi.fn(),
    modalityOf: () => "weight_reps",
    ...over,
  };
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  const { result, unmount } = renderHook(() => useRoutineSave(input), { wrapper });
  return { result, unmount, queryClient, input };
}

const listIds = (queryClient: QueryClient) => (queryClient.getQueryData<Routine[]>(ROUTINE_KEYS.list) ?? []).map((r) => r.id);

describe("minor 1020 — the Save hook takes modalityOf from the editor", () => {
  it("minor 1020: it renders with no catalog provider, and the body's rows follow the modality it is given", async () => {
    const { result, input } = setup({ modalityOf: () => "duration" });
    await act(() => result.current.save());
    const body = vi.mocked(input.write).mock.calls[0]![0] as { items: { sets: unknown[] }[] };
    expect(body.items[0]!.sets[0]).toEqual({ setType: "working" });
  });
});

describe("minor 1015 — a throw after a landed save", () => {
  it("minor 1015: no save failure shows, the throw is reported once as after-save, and Save stays latched", async () => {
    const error = new Error("navigation failed");
    const { result, input } = setup({
      onSaved: vi.fn(() => {
        throw error;
      }),
    });
    await act(() => result.current.save());
    expect(result.current.formError).toBeNull();
    expect(result.current.saving).toBe(true);
    expect(observability.reportError.mock.calls).toEqual([[error, { source: "routines", op: "after-save" }]]);
    await act(() => result.current.save());
    expect(input.write).toHaveBeenCalledTimes(1);
    // minor 1155
    expect(input.onSavedFallback).toHaveBeenCalledTimes(1);
    expect(input.onSavedFallback).toHaveBeenCalledWith({ id: pushA.id });
  });
});

describe("minor 1155 — the fallback after a throw", () => {
  it("minor 1155: a fallback that throws too is reported as after-save, and Save stays latched", async () => {
    const first = new Error("navigation failed");
    const again = new Error("fallback failed");
    const { result, input } = setup({
      onSaved: vi.fn(() => {
        throw first;
      }),
      onSavedFallback: vi.fn(() => {
        throw again;
      }),
    });
    await act(() => result.current.save());
    expect(observability.reportError.mock.calls).toEqual([
      [first, { source: "routines", op: "after-save" }],
      [again, { source: "routines", op: "after-save" }],
    ]);
    expect(result.current.saving).toBe(true);
    await act(() => result.current.save());
    expect(input.write).toHaveBeenCalledTimes(1);
  });
});

describe("minor 1016 — a save 404 after the editor left", () => {
  it("minor 1016: the routine leaves the cached list and its detail at once", async () => {
    const held = deferred<{ id: string }>();
    const { result, unmount, queryClient } = setup({ write: vi.fn(() => held.promise) });
    let saving!: Promise<void>;
    act(() => {
      saving = result.current.save();
    });
    unmount();
    held.reject(notFound());
    await saving;
    expect(listIds(queryClient)).toEqual([OTHER.id]);
    expect(queryClient.getQueryState(ROUTINE_KEYS.detail(pushA.id))).toBeUndefined();
  });

  it("Review Focus 2: a 404 while mounted keeps the routine cached until the editor unmounts", async () => {
    const { result, unmount, queryClient } = setup({ write: vi.fn().mockRejectedValue(notFound()) });
    await act(() => result.current.save());
    expect(result.current.gone).toBe(true);
    expect(listIds(queryClient)).toEqual([pushA.id, OTHER.id]);
    unmount();
    expect(listIds(queryClient)).toEqual([OTHER.id]);
  });
});
