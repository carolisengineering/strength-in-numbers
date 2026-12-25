import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { SetFields } from "./SetFields";
import { draftFromSet, unitDefaultsFor, type SetDraft } from "./setDraft";

const initial: SetDraft = { ...draftFromSet(null, unitDefaultsFor("kg", "weight_reps"), "k"), weight: "60", reps: "8" };

function Entry({ leading, moreExtra }: { leading?: ReactNode; moreExtra?: ReactNode }) {
  const [draft, setDraft] = useState(initial);
  return (
    <SetFields
      variant="entry"
      exerciseName="X"
      modality="weight_reps"
      draft={draft}
      errors={{}}
      idPrefix="t"
      onChange={(field, value) => setDraft((d) => ({ ...d, [field]: value }))}
      {...(leading === undefined ? {} : { leading })}
      {...(moreExtra === undefined ? {} : { moreExtra })}
    />
  );
}

const actions = () => document.querySelector<HTMLElement>("[data-panel-actions]")!;

describe("17.9 AC21 — the panel's leading and More slots", () => {
  it("leading is drawn first in the panel's actions, before Warm-up", () => {
    render(<Entry leading={<button type="button">Cancel</button>} />);
    const names = [...actions().querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(names).toEqual(["Cancel", "Warm-up for X", "More set options for X"]);
  });

  it("moreExtra is absent until More opens, then is the last child of More's block", async () => {
    const user = userEvent.setup();
    render(<Entry moreExtra={<button type="button">Delete set</button>} />);
    expect(screen.queryByRole("button", { name: "Delete set" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "More set options for X" }));
    const button = screen.getByRole("button", { name: "Delete set" });
    expect(button.parentElement!.lastElementChild).toBe(button);
    expect(button.parentElement!.parentElement).toBe(actions().parentElement);
  });

  it("with neither slot, the actions' markup is today's", () => {
    render(<Entry />);
    expect(actions().children).toHaveLength(2);
    expect(actions().firstElementChild!.getAttribute("aria-label")).toBe("Warm-up for X");
  });
});
