import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { memoryStorageAdapter } from "../storage/storage";
import { DevicePreference } from "./devicePreference";
import { usePreference } from "./usePreference";

describe("refactor PR 7b — usePreference", () => {
  it("returns the value and follows a write", () => {
    const pref = new DevicePreference("sin:pref:test", { parse: (raw) => raw === "on", format: (on: boolean) => (on ? "on" : null) }, memoryStorageAdapter());
    const { result } = renderHook(() => usePreference(pref));
    expect(result.current).toBe(false);
    act(() => pref.write(true));
    expect(result.current).toBe(true);
  });
});

describe("minor 900 — usePreference takes only a primitive value", () => {
  it("an object-valued preference doesn't type-check", () => {
    const objectPref = new DevicePreference<{ on: boolean }>(
      "sin:pref:test",
      { parse: (raw) => ({ on: raw === "on" }), format: (v) => (v.on ? "on" : null) },
      memoryStorageAdapter(),
    );
    // @ts-expect-error minor 900: useSyncExternalStore compares snapshots by identity, so a fresh object each read would loop
    const useObjectPref = () => usePreference(objectPref);
    expect(useObjectPref).toBeTypeOf("function");
  });
});
