import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useAnnouncement } from "./useAnnouncement";

/** Refactor PR 3b — one "say it on the status line, then move focus there" for the Hevy screens. */
let latest: ReturnType<typeof useAnnouncement> | null = null;
function Probe() {
  const announcement = useAnnouncement();
  latest = announcement;
  return (
    <>
      <button type="button">elsewhere</button>
      <p ref={announcement.ref} tabIndex={-1} role="status">
        {announcement.text}
      </p>
    </>
  );
}

describe("useAnnouncement", () => {
  it("starts empty and leaves focus alone", () => {
    render(<Probe />);
    expect(screen.getByRole("status").textContent).toBe("");
    expect(document.activeElement).toBe(document.body);
  });

  it("shows the text and focuses the line on every announce, the same text twice included", () => {
    render(<Probe />);
    act(() => latest!.announce("Saved."));
    expect(screen.getByRole("status").textContent).toBe("Saved.");
    expect(document.activeElement).toBe(screen.getByRole("status"));

    screen.getByRole("button", { name: "elsewhere" }).focus();
    act(() => latest!.announce("Saved."));
    expect(document.activeElement).toBe(screen.getByRole("status"));
  });
});
