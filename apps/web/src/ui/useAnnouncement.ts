import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/**
 * A polite status line that says what just happened and takes focus (the Hevy key, mapping and pairings screens).
 * `text` starts empty (the line mounts empty at first paint); every `announce` — the same words twice included —
 * moves focus to `ref` after the line has rendered its new text, so focus lands on the words.
 */
export function useAnnouncement(): { text: string; announce(text: string): void; ref: RefObject<HTMLParagraphElement | null> } {
  const [announcement, setAnnouncement] = useState({ text: "", seq: 0 });
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (announcement.seq > 0) ref.current?.focus();
  }, [announcement.seq]);
  const announce = useCallback((text: string) => setAnnouncement((a) => ({ text, seq: a.seq + 1 })), []);
  return { text: announcement.text, announce, ref };
}
