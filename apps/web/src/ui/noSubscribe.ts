/** `useSyncExternalStore`'s subscribe for a store that isn't there: nothing to watch, nothing to undo. */
export const noSubscribe = (): (() => void) => () => {};
