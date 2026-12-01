import { useCallback, useState } from "react";

interface Session<T> {
  readonly target: T;
  readonly session: number;
  readonly open: boolean;
}

/**
 * A sheet's open state: `target` is what it is open for (`true` for a sheet with no target) and stays `null` until the
 * first `show`, so the sheet mounts only then. Each `show` starts a new session (render the sheet with
 * `key={sessionKey}` so its form state resets); `hide` keeps the target and session, so the sheet can animate closed.
 */
export function useSheetSession<T = true>(): {
  target: T | null;
  sessionKey: number;
  open: boolean;
  show(target: T): void;
  hide(): void;
} {
  const [state, setState] = useState<Session<T> | null>(null);
  const show = useCallback((target: T) => setState((s) => ({ target, session: (s?.session ?? 0) + 1, open: true })), []);
  const hide = useCallback(() => setState((s) => s && { ...s, open: false }), []);
  return { target: state?.target ?? null, sessionKey: state?.session ?? 0, open: state?.open ?? false, show, hide };
}
