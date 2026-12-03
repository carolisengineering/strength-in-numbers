import { onlineManager } from "@tanstack/react-query";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { stubOnline } from "./onlineStub";

// Registered before the stub, as a file's own afterEach is: after hooks run as a stack, so this one runs after the
// stub's reset and sees the browser back online.
const seenByOwnAfterEach: boolean[] = [];
afterEach(() => {
  seenByOwnAfterEach.push(navigator.onLine);
});

const online = stubOnline();

describe("stubOnline", () => {
  it("set(false) makes navigator.onLine false, set(true) true again", () => {
    expect(navigator.onLine).toBe(true);
    online.set(false);
    expect(navigator.onLine).toBe(false);
    online.set(true);
    expect(navigator.onLine).toBe(true);
  });

  it("a test that goes offline…", () => {
    online.set(false);
    onlineManager.setOnline(false);
    expect(navigator.onLine).toBe(false);
  });

  it("…leaves the next test online, for the browser and for TanStack", () => {
    expect(navigator.onLine).toBe(true);
    expect(onlineManager.isOnline()).toBe(true);
  });

  afterAll(() => {
    // The file's own afterEach, registered first, always ran after the stub's reset.
    expect(seenByOwnAfterEach).toEqual([true, true, true]);
  });
});
