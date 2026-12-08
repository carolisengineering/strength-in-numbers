import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatusAnnouncer, useStatusAnnouncer } from "./StatusAnnouncer";

let latest: ReturnType<typeof useStatusAnnouncer> | null = null;
function Probe() {
  const announcer = useStatusAnnouncer();
  latest = announcer;
  return (
    <>
      <button type="button">elsewhere</button>
      <StatusAnnouncer announcement={announcer.announcement} testId="probe-status" />
    </>
  );
}

describe("minor 827 — one status line that speaks a repeated sentence", () => {
  it("minor 827: the same sentence announced twice is two announcements", () => {
    render(<Probe />);
    const region = screen.getByTestId("probe-status");
    const added: string[] = [];
    const collect = (records: MutationRecord[]) => {
      for (const record of records) for (const node of record.addedNodes) added.push(node.textContent ?? "");
    };
    const observer = new MutationObserver(collect);
    observer.observe(region, { childList: true, subtree: true });

    act(() => latest!.announce("Saved."));
    const first = region.firstElementChild;
    act(() => latest!.announce("Saved."));
    collect(observer.takeRecords()); // records not yet delivered to the callback
    observer.disconnect();

    expect(added).toEqual(["Saved.", "Saved."]);
    expect(region.firstElementChild).not.toBe(first);
  });

  it("Review Focus 5: the region is there and empty at first paint, and announcing never moves focus", () => {
    render(<Probe />);
    expect(screen.getByRole("status").textContent).toBe("");
    const elsewhere = screen.getByRole("button", { name: "elsewhere" });
    elsewhere.focus();
    act(() => latest!.announce("Saved."));
    expect(screen.getByRole("status").textContent).toBe("Saved.");
    expect(document.activeElement).toBe(elsewhere);
  });

  it("Review Focus 4: announce keeps its identity across renders", () => {
    const { rerender } = render(<Probe />);
    const announce = latest!.announce;
    rerender(<Probe />);
    act(() => latest!.announce("Saved."));
    expect(latest!.announce).toBe(announce);
  });
});
