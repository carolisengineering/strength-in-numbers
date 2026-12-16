/** Refactor 2 PR 7: every set of every exercise, whatever its type (`finishStats` counts working sets only). */
export const countSets = (exercises: readonly { readonly sets: readonly unknown[] }[]): number => exercises.reduce((n, e) => n + e.sets.length, 0);
