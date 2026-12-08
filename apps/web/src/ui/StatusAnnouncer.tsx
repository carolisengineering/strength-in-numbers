import { useCallback, useState } from "react";

import { VisuallyHidden } from "./VisuallyHidden";

export interface Announcement {
  readonly text: string;
  readonly count: number;
}

/**
 * One polite status line for the live and edit workout screens (minor 827): each announcement is a fresh node, so the
 * same words twice are spoken twice. It never moves focus (compare `useAnnouncement`, which does).
 */
export function useStatusAnnouncer(): { announcement: Announcement; announce: (text: string) => void } {
  const [announcement, setAnnouncement] = useState<Announcement>({ text: "", count: 0 });
  // One function for the component's life: `useUndoLastLog` lists it as an effect dependency.
  const announce = useCallback((text: string) => setAnnouncement((a) => ({ text, count: a.count + 1 })), []);
  return { announcement, announce };
}

/** The line itself: mounted empty from first paint, so its first announcement is heard. */
export function StatusAnnouncer({ announcement, testId }: { announcement: Announcement; testId: string }) {
  return (
    <p role="status" data-testid={testId}>
      <VisuallyHidden key={announcement.count}>{announcement.text}</VisuallyHidden>
    </p>
  );
}
