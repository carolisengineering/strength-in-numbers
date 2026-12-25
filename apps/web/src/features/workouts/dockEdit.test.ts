import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import type { SetEntry } from "@sin/core";

import { makeSet } from "../../test/workoutFixtures";
import { createDockEditStore, type DockConfirm } from "./dockEdit";

// Plain ids keep the rule readable; makeSet validates its own input, so they are set on its result.
const withIds = (setNumber: number, id: string, clientGeneratedId: string): SetEntry => ({ ...makeSet({ setNumber }), id: id as SetEntry["id"], clientGeneratedId });
const one = withIds(1, "s1", "c1");
const two = withIds(2, "s2", "c2");
const confirm = (): DockConfirm => ({ question: "q", deleting: false, keep: () => {}, onDelete: () => {}, keepRef: createRef() });

describe("17.9 AC24 — one edit at a time", () => {
  it("no edit: a tap loads that row", () => {
    const store = createDockEditStore();
    store.begin(two, "e1");
    expect(store.getSnapshot().editing).toEqual({ set: two, exerciseId: "e1", from: null, card: null });
  });

  it("an unchanged edit: a tap on the same row ends it", () => {
    const store = createDockEditStore();
    store.begin(two, "e1");
    store.begin(two, "e1");
    expect(store.getSnapshot().editing).toBeNull();
  });

  it("a changed edit: a tap on the same row does nothing", () => {
    const store = createDockEditStore();
    store.begin(two, "e1");
    store.setDirty(true);
    store.begin(two, "e1");
    expect(store.getSnapshot().editing?.set).toBe(two);
  });

  it("an unchanged edit: a tap on another row switches to it", () => {
    const store = createDockEditStore();
    store.begin(two, "e1");
    store.begin(one, "e1");
    expect(store.getSnapshot().editing?.set).toBe(one);
  });

  it("a changed edit: a tap on another row does nothing", () => {
    const store = createDockEditStore();
    store.begin(two, "e1");
    store.setDirty(true);
    store.begin(one, "e1");
    expect(store.getSnapshot().editing?.set).toBe(two);
  });

  it("a key-swapped copy of the edited set (the server id, the same client key) is the same row", () => {
    const store = createDockEditStore();
    const queued = withIds(2, "c2", "c2");
    store.begin(queued, "e1");
    store.begin({ ...queued, id: "server-2" as SetEntry["id"] }, "e1");
    expect(store.getSnapshot().editing).toBeNull();
  });

  it("setDirty notifies no subscriber", () => {
    const store = createDockEditStore();
    store.begin(two, "e1");
    const listener = vi.fn();
    store.subscribe(listener);
    store.setDirty(true);
    expect(listener).not.toHaveBeenCalled();
  });

  it("begin and end reset dirty and the confirm", () => {
    const store = createDockEditStore();
    store.begin(two, "e1");
    store.setDirty(true);
    store.publishConfirm(confirm());
    store.end();
    expect(store.getSnapshot()).toEqual({ editing: null, confirm: null });
    store.begin(two, "e1");
    store.begin(one, "e1"); // not dirty any more, so it switches
    expect(store.getSnapshot().editing?.set).toBe(one);
  });
});
