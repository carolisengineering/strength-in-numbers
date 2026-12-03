import type { Exercise } from "@sin/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

import { CatalogProvider } from "../features/catalog/CatalogProvider";
import { catalogKey, recentsKey } from "../features/catalog/constants";
import { memoryStorageAdapter, type StorageAdapter } from "../storage/storage";
import { USER_ID } from "./env";

/**
 * Shared scaffolding for catalog component tests. Each test file still mocks
 * `@auth0/auth0-react` itself (`vi.mock` is hoisted per file) with a
 * `useAuth0()` that returns stable `getAccessTokenSilently` / `logout` fns.
 */
export { API_BASE_URL, USER_ID, stubWebEnv } from "./env";

/** A storage adapter pre-loaded with a valid catalog + recents for `USER_ID`. */
export function seededStorage(
  rows: Exercise[],
  recentIds: string[] = [],
  syncToken: string | null = "1.100",
): StorageAdapter {
  return memoryStorageAdapter({
    [catalogKey(USER_ID)]: JSON.stringify({ version: 1, rows, syncToken }),
    [recentsKey(USER_ID)]: JSON.stringify({ version: 1, ids: recentIds }),
  });
}

export function CatalogTestProviders({
  storage,
  children,
}: {
  storage: StorageAdapter;
  children: ReactNode;
}) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <CatalogProvider userId={USER_ID} storage={storage}>
        {children}
      </CatalogProvider>
    </QueryClientProvider>
  );
}
