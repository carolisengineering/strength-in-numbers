import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { guardedBy } from "./readGuard";

/** Refactor PR 3a — one spreadable read guard for every mutation that patches a cached workout from its response. */
describe("guardedBy", () => {
  const clients: QueryClient[] = [];
  const make = () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    clients.push(qc);
    return qc;
  };
  afterEach(() => {
    for (const qc of clients.splice(0)) qc.clear();
  });

  it("guards the key the variables give, and re-reads it when a read started while the write was pending", async () => {
    const qc = make();
    const cancel = vi.spyOn(qc, "cancelQueries");
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const guard = guardedBy(qc, (v: { workoutId: string }) => ["workouts", "detail", v.workoutId]);

    const context = await guard.onMutate({ workoutId: "w1" });
    expect(cancel).toHaveBeenCalledWith({ queryKey: ["workouts", "detail", "w1"] });

    qc.fetchQuery({ queryKey: ["workouts", "detail", "w1"], queryFn: () => new Promise(() => {}) }).catch(() => {}); // canceled by clear()
    guard.onSettled(undefined, null, { workoutId: "w1" }, context);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["workouts", "detail", "w1"] });
  });

  it("with a fixed key, re-reads nothing when no read was interrupted or started", async () => {
    const qc = make();
    const cancel = vi.spyOn(qc, "cancelQueries");
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const guard = guardedBy(qc, () => ["workouts", "active"]);

    const context = await guard.onMutate(undefined);
    expect(cancel).toHaveBeenCalledWith({ queryKey: ["workouts", "active"] });
    guard.onSettled(undefined, null, undefined, context);
    expect(invalidate).not.toHaveBeenCalled();
  });
});
