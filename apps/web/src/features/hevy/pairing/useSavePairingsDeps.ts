import { onlineManager } from "@tanstack/react-query";
import { useMemo } from "react";

import { useCatalogStore } from "../../catalog/CatalogProvider";
import { refreshCatalogOrThrow } from "../../catalog/refreshCatalogOrThrow";
import { visibleRows } from "../../catalog/visibility";
import { useMappingMutations } from "../mapping/useMappingMutations";
import { sleep } from "../sharedClient";
import type { SavePairingsDeps } from "./savePairings";

/**
 * Minor 187: what `savePairings` needs, from the catalog store and the mapping writes. The patch goes through
 * `useMappingMutations`, so its reply is written into `["hevy","mapping"]` and the status is re-read (AC28). The
 * store's `refresh` never rejects, so a refresh that leaves the store in error rejects here, with why
 * (`refreshCatalogOrThrow`, minor 1190): a retry must not reuse a stale list.
 */
export function useSavePairingsDeps(): SavePairingsDeps {
  const store = useCatalogStore();
  const { patch } = useMappingMutations();
  const patchMapping = patch.mutateAsync;
  return useMemo(
    () => ({
      createCustom: (input) => store.createCustom(input),
      // Rejects with why the refresh failed (minor 1190).
      refresh: (force) => refreshCatalogOrThrow(store, force),
      visibleRows: () => visibleRows(store.getState().rows),
      patchMapping: (body) => patchMapping(body),
      sleep,
      now: () => Date.now(),
      isOnline: () => onlineManager.isOnline(),
    }),
    [store, patchMapping],
  );
}
