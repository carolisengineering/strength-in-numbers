import type { CatalogRefreshFailure } from "./catalogSync";
import type { CatalogStore } from "./catalogStore";

/** A forced catalog refresh that ended in error, carrying why (minor 1190). The message is static. */
export class CatalogRefreshError extends Error {
  override readonly name = "CatalogRefreshError";
  readonly network: boolean;
  readonly requestId: string | null;

  constructor(failure: CatalogRefreshFailure) {
    super("catalog refresh failed");
    this.network = failure.network;
    this.requestId = failure.requestId;
  }
}

/**
 * The savers' refresh (Spec 10.4's import, Spec 20.1's pairings): the store's `refresh` never rejects, so this
 * rejects when the run it awaited left the catalog in error, with why that run failed.
 */
export async function refreshCatalogOrThrow(
  store: Pick<CatalogStore, "refresh" | "getState" | "lastRefreshFailure">,
  force: boolean,
): Promise<void> {
  await store.refresh(force);
  if (store.getState().status === "error") {
    throw new CatalogRefreshError(store.lastRefreshFailure() ?? { network: false, requestId: null });
  }
}
