import { useEffect, useRef, type RefObject } from "react";

/**
 * Refactor 2 PR 7: whether the component is still mounted, for a callback that lands after an `await` (a save the
 * lifter closed the sheet on). False during the first render, true from the effect, false after unmount, and true
 * again after StrictMode's double effect. Not `useMounted` (`ui/useMounted.ts`), a state value for live regions.
 */
export function useMountedRef(): RefObject<boolean> {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}
