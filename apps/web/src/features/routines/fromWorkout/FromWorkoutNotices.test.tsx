import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { importNoticeText } from "../import/messages";
import { FromWorkoutNotices } from "./FromWorkoutNotices";

afterEach(cleanup);

describe("minor 1167 — the sections line falls back to Spec 10.4's when no empty section left", () => {
  it("minor 1167: an empty emptyNames list reads as Spec 10.4's line", () => {
    const notice = { code: "sections-left-out", count: 1, names: ["S9"], emptyNames: [] } as const;
    render(<FromWorkoutNotices notices={[notice]} />);
    expect(screen.getByRole("alert").textContent).toBe(importNoticeText({ code: "sections-left-out", count: 1, names: ["S9"] }));
  });
});
