import { useEffect, useState } from "react";

/**
 * False on the first render, true once the first effect has run. A live region that must mount empty from first
 * paint (so a screen reader hears its first message) reads this before filling itself.
 */
export function useMounted(): boolean {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted;
}
