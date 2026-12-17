import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

import { memoryStorageAdapter, type StorageAdapter } from "./storage";
import { clearIfWorkout, StoredFile, type StoredRead } from "./storedFile";

const KEY = "sin:test:file";
const Schema = z.object({ v: z.literal(1), workoutId: z.string() });
type TestFile = z.infer<typeof Schema>;
const parse = (json: unknown): TestFile | null => {
  const result = Schema.safeParse(json);
  return result.success ? result.data : null;
};

/** A memory adapter whose get / set / remove throw on demand. */
function throwingAdapter(initial: Record<string, string> = {}) {
  const inner = memoryStorageAdapter(initial);
  const fail: { get?: Error; set?: Error; remove?: Error } = {};
  const adapter: StorageAdapter = {
    get: (key) => {
      if (fail.get) throw fail.get;
      return inner.get(key);
    },
    set: (key, value) => {
      if (fail.set) throw fail.set;
      inner.set(key, value);
    },
    remove: (key) => {
      if (fail.remove) throw fail.remove;
      inner.remove(key);
    },
    keys: () => inner.keys(),
  };
  return { adapter, inner, fail };
}

describe("refactor PR 7a — StoredFile.read", () => {
  it("is absent when nothing is stored", () => {
    expect(new StoredFile(memoryStorageAdapter(), KEY, parse).read()).toEqual({ kind: "absent" });
  });

  it("is the parsed value when the stored JSON passes the parse", () => {
    const storage = memoryStorageAdapter({ [KEY]: JSON.stringify({ v: 1, workoutId: "w1" }) });
    expect(new StoredFile(storage, KEY, parse).read()).toEqual({ kind: "value", value: { v: 1, workoutId: "w1" } });
    expect(storage.get(KEY)).not.toBeNull();
  });

  // Refactor 2 PR 3b §4.4: an unreadable file says why: `json` when JSON.parse threw, `refused` when the parse did.
  it.each([
    ["not JSON", "{nope", parse, "json"],
    ["a parse that returns null", JSON.stringify({ v: 2 }), parse, "refused"],
    [
      "a parse that throws",
      JSON.stringify({ v: 1, workoutId: "w1" }),
      () => {
        throw new TypeError("odd shape");
      },
      "refused",
    ],
  ] as const)("is unreadable for %s, and the key is gone", (_label, raw, parser, reason) => {
    const storage = memoryStorageAdapter({ [KEY]: raw });
    expect(new StoredFile<TestFile>(storage, KEY, parser).read()).toStrictEqual({ kind: "unreadable", removed: true, reason });
    expect(storage.get(KEY)).toBeNull();
  });

  it("returns a failed remove of a bad value as removeError instead of throwing", () => {
    const { adapter, fail } = throwingAdapter({ [KEY]: "{nope" });
    const error = new Error("remove refused");
    fail.remove = error;
    const file = new StoredFile(adapter, KEY, parse);
    expect(() => file.read()).not.toThrow();
    expect(file.read()).toStrictEqual({ kind: "unreadable", removed: false, removeError: error, reason: "json" });
  });

  it("is blocked, holding the error, when get throws", () => {
    const { adapter, fail } = throwingAdapter({ [KEY]: JSON.stringify({ v: 1, workoutId: "w1" }) });
    const error = new Error("get refused");
    fail.get = error;
    expect(new StoredFile(adapter, KEY, parse).read()).toEqual({ kind: "blocked", error });
  });
});

describe("minor 896 — a parse that returns undefined is refused like null", () => {
  it("minor 896: the read is unreadable, and the key is gone", () => {
    const storage = memoryStorageAdapter({ [KEY]: JSON.stringify({ v: 1, workoutId: "w1" }) });
    expect(new StoredFile<TestFile | undefined>(storage, KEY, () => undefined).read()).toStrictEqual({ kind: "unreadable", removed: true, reason: "refused" });
    expect(storage.get(KEY)).toBeNull();
  });

  it("minor 1289: a value read is never undefined, in its type too", () => {
    expectTypeOf<Extract<StoredRead<string | undefined>, { kind: "value" }>["value"]>().toEqualTypeOf<string>();
  });

  it.each([0, "", false])("Review Focus 1: a falsy value that isn't null still reads as a value (%j)", (v) => {
    const storage = memoryStorageAdapter({ [KEY]: JSON.stringify({ v: 1, workoutId: "w1" }) });
    expect(new StoredFile(storage, KEY, () => v).read()).toStrictEqual({ kind: "value", value: v });
    expect(storage.get(KEY)).not.toBeNull();
  });
});

describe("refactor PR 7a — StoredFile.write", () => {
  it("stores the value as JSON", () => {
    const storage = memoryStorageAdapter();
    expect(new StoredFile(storage, KEY, parse).write({ v: 1, workoutId: "w1" })).toEqual({ ok: true });
    expect(storage.get(KEY)).toBe(JSON.stringify({ v: 1, workoutId: "w1" }));
  });

  it("removes the key for null", () => {
    const storage = memoryStorageAdapter({ [KEY]: JSON.stringify({ v: 1, workoutId: "w1" }) });
    expect(new StoredFile(storage, KEY, parse).write(null)).toEqual({ ok: true });
    expect(storage.get(KEY)).toBeNull();
  });

  it("returns a throwing set as { ok: false, error } instead of throwing", () => {
    const { adapter, fail } = throwingAdapter();
    const error = new Error("quota");
    fail.set = error;
    expect(new StoredFile(adapter, KEY, parse).write({ v: 1, workoutId: "w1" })).toEqual({ ok: false, error });
  });

  it("returns a throwing remove as { ok: false, error } instead of throwing", () => {
    const { adapter, fail } = throwingAdapter({ [KEY]: "{}" });
    const error = new Error("remove refused");
    fail.remove = error;
    expect(new StoredFile(adapter, KEY, parse).write(null)).toEqual({ ok: false, error });
  });
});

describe("refactor PR 7a — clearIfWorkout", () => {
  it("removes the value that belongs to the workout", () => {
    const storage = memoryStorageAdapter({ [KEY]: JSON.stringify({ v: 1, workoutId: "w1" }) });
    clearIfWorkout(storage, KEY, "w1");
    expect(storage.get(KEY)).toBeNull();
  });

  it("leaves another workout's value", () => {
    const storage = memoryStorageAdapter({ [KEY]: JSON.stringify({ v: 1, workoutId: "w2" }) });
    clearIfWorkout(storage, KEY, "w1");
    expect(storage.get(KEY)).not.toBeNull();
  });

  it("leaves an unreadable value and doesn't throw", () => {
    const storage = memoryStorageAdapter({ [KEY]: "{nope" });
    expect(() => clearIfWorkout(storage, KEY, "w1")).not.toThrow();
    expect(storage.get(KEY)).toBe("{nope");
  });

  it("doesn't throw when get throws", () => {
    const { adapter, fail } = throwingAdapter();
    fail.get = new Error("get refused");
    expect(() => clearIfWorkout(adapter, KEY, "w1")).not.toThrow();
  });
});
