import type { Exercise } from "@sin/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

import { CatalogProvider } from "../features/catalog/CatalogProvider";
import { catalogKey, recentsKey } from "../features/catalog/constants";
import { memoryStorageAdapter, type StorageAdapter } from "../storage/storage";
import { watchClient } from "./busy";
import { USER_ID } from "./env";

/**
 * Shared scaffolding for catalog component tests. The standard `auth` and
 * `useAuth0` mock are registered in `test/setup.ts`; a file with a different
 * state (stable `getAccessTokenSilently` / `logout` fns, as most catalog tests
 * use) mocks `@auth0/auth0-react` itself, which wins.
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
    () => watchClient(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <CatalogProvider userId={USER_ID} storage={storage}>
        {children}
      </CatalogProvider>
    </QueryClientProvider>
  );
}
