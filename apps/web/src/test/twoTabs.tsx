import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { queries, render, within, type BoundFunctions } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { onTestFinished, vi } from "vitest";

import { routes } from "../app/router";
import { TabsContext } from "../storage/TabsContext";
import type { Tabs } from "../storage/tabs";
import { fakeTabBus, queuedTabLocks } from "./tabFakes";
import { makeQueryClient } from "./workoutHarness";

export interface TestTab {
  label: string;
  container: HTMLElement;
  /** Queries inside this tab's tree only (`screen` would see both). */
  view: BoundFunctions<typeof queries>;
  router: ReturnType<typeof createMemoryRouter>;
  queryClient: QueryClient;
  user: ReturnType<typeof userEvent.setup>;
  tabs: Tabs;
}

/**
 * Spec 06.6: two tabs of the app on one page. Each tree has its own query client and router, and its own lock handle
 * and channel, over one browser storage, one lock manager (`queuedTabLocks({ autoGrant: true })`) and one bus, and the
 * same MSW server; each tree gets its own through `TabsContext`. Every storage write is announced to both
 * trees, the writer's too (a reload of what it wrote changes nothing), standing in for the `storage` event.
 * Call `prepareApp` first, and `cleanupApp` after.
 */
export function renderTwoTabs(
  path: string,
  state?: unknown,
): { A: TestTab; B: TestTab; locks: ReturnType<typeof queuedTabLocks>; bus: ReturnType<typeof fakeTabBus> } {
  const locks = queuedTabLocks({ autoGrant: true });
  const bus = fakeTabBus();
  const announce = (key: string) => bus.announceWrite(null, key);
  const setItem = Storage.prototype.setItem;
  const removeItem = Storage.prototype.removeItem;
  const sets = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
    setItem.call(this, key, value);
    announce(key);
  });
  const removes = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (this: Storage, key: string) {
    removeItem.call(this, key);
    announce(key);
  });
  // After `cleanup()` has unmounted both trees (setup's afterEach runs first).
  onTestFinished(() => {
    sets.mockRestore();
    removes.mockRestore();
  });
  const open = (label: string): TestTab => {
    const tab = bus.tab(locks.forTab(label), label);
    const tabs: Tabs = { ...tab.tabs, externalWrites: tab.externalWrites };
    const queryClient = makeQueryClient();
    const pathEntry = state === undefined ? path : { pathname: path, state };
    const router = createMemoryRouter(routes, { initialEntries: [pathEntry] });
    const container = document.body.appendChild(document.createElement("div"));
    container.dataset.tab = label;
    render(
      <TabsContext.Provider value={tabs}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </TabsContext.Provider>,
      { container },
    );
    return { label, container, view: within(container), router, queryClient, user: userEvent.setup(), tabs };
  };
  const A = open("A");
  const B = open("B");
  return { A, B, locks, bus };
}
