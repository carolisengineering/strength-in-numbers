import type { CatalogState } from "./types";

/**
 * Minor 1331: whether this visit's catalog refresh has landed, the one rule for "may an exercise missing from the
 * catalog be called gone (deleted, retired, unpaired)?". The copy stored on the device (`syncToken`) doesn't count: an
 * exercise created on another device since it was stored is missing from it until the refresh lands.
 */
export function catalogSynced(state: Pick<CatalogState, "lastRefreshAt">): boolean {
  return state.lastRefreshAt !== null;
}
