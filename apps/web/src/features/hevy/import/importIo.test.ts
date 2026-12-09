import type { HevyImportResult, HevyImportWorkout } from "@sin/core";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { makeImportWorkout } from "../../../test/hevyImportFakes";
import { HEVY_KEYS } from "../keys";
import { ImportIo } from "./importIo";

function setup() {
  const queryClient = new QueryClient();
  const cancel = vi.spyOn(queryClient, "cancelQueries").mockResolvedValue(undefined);
  return { io: new ImportIo(queryClient), cancel };
}

describe("ImportIo (refactor PR 14a): the Hevy import's run state", () => {
  it("opening I/O aborts the controller opened before it", () => {
    const { io } = setup();
    const first = io.beginIo();
    const second = io.beginIo();
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
    io.stopIo();
    expect(second.signal.aborted).toBe(true);
  });

  it("minors 231, 245, 272: stopIo cancels the template read only while this import owns it", () => {
    const { io, cancel } = setup();
    let owns = true;
    io.ownTemplates({ owned: () => owns });
    io.stopIo();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith({ queryKey: HEVY_KEYS.templates });

    // A read it joined (or one already settled) is never canceled.
    owns = false;
    io.ownTemplates({ owned: () => owns });
    io.stopIo();
    expect(cancel).toHaveBeenCalledTimes(1);

    // stopIo forgets the read: a second stop cancels nothing.
    io.ownTemplates({ owned: () => true });
    io.stopIo();
    io.stopIo();
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it("a settled I/O is forgotten, so a later stop aborts nothing that ran", () => {
    const { io } = setup();
    const done = io.beginIo();
    io.ioSettled();
    io.stopIo();
    expect(done.signal.aborted).toBe(false);
  });

  it("AC20: one runner at a time; end frees it", () => {
    const { io } = setup();
    expect(io.tryBegin()).toBe(true);
    expect(io.tryBegin()).toBe(false);
    io.end();
    expect(io.tryBegin()).toBe(true);
  });

  it("Stop has its own signal, apart from the I/O one", () => {
    const { io } = setup();
    const read = io.beginIo();
    const stop = io.armStop();
    expect(io.shouldStop()).toBe(false);
    io.requestStop();
    expect(io.shouldStop()).toBe(true);
    expect(stop.aborted).toBe(true);
    expect(read.signal.aborted).toBe(false);

    // Opening I/O never stops a run.
    const next = io.armStop();
    expect(io.shouldStop()).toBe(false);
    io.beginIo();
    expect(next.aborted).toBe(false);

    // Once disarmed, a Stop is only remembered.
    io.disarmStop();
    io.requestStop();
    expect(next.aborted).toBe(false);
    expect(io.shouldStop()).toBe(true);
  });

  it("the generation never goes backward, whichever of the class's and the reducer's is ahead", () => {
    const { io } = setup();
    expect(io.nextGeneration(9)).toBe(10);
    expect(io.nextGeneration(5)).toBe(11);
    expect(io.nextGeneration(20)).toBe(21);
  });

  it("a run starts with its batches and no results; results add up as reported", () => {
    const { io } = setup();
    // Minor 997: the batch and results are typed fixtures.
    const batch: HevyImportWorkout[] = [makeImportWorkout("w1")];
    const result = (outcome: HevyImportResult["outcome"]): HevyImportResult => ({
      hevyWorkoutId: "w1",
      outcome,
      workoutId: null,
      matchedWorkoutId: null,
      unpaired: [],
      drops: [],
      notices: [],
      exerciseCount: 0,
      setCount: 0,
    });
    io.addResults([result("create")]);
    io.startRun([batch]);
    expect(io.batches).toEqual([batch]);
    expect(io.results).toEqual([]);
    io.addResults([result("create")]);
    io.addResults([result("duplicate")]);
    expect(io.results.map((r) => r.outcome)).toEqual(["create", "duplicate"]);
  });

  it("the dry run's flag starts clear and holds what it is set to", () => {
    const { io } = setup();
    expect(io.checking).toBe(false);
    io.checking = true;
    expect(io.checking).toBe(true);
  });
});
