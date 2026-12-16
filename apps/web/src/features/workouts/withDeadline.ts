/**
 * Refactor 2 PR 7: `run`'s result, or what `onTimeout` returns or throws once `ms` have passed, whichever is first.
 * The timer is set before `run` starts, so work timed for the same instant loses, as each site's own race did. The
 * timer is cleared in every case, and the loser is never awaited. `onTimeout` runs only when the timer fires, so an
 * error it builds reads the clock and the phone's state then (the regroup queue's `onlineManager`, minor 1072).
 */
export async function withDeadline<T>(run: () => Promise<T>, ms: number, onTimeout: () => T | PromiseLike<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      try {
        resolve(onTimeout());
      } catch (error) {
        reject(error);
      }
    }, ms);
  });
  try {
    return await Promise.race([run(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
