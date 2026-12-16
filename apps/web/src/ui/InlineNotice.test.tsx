import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { cssRuleBody, filesUnder, readSource } from "../test/sourceScan";
import { InlineNotice } from "./InlineNotice";
import { RequestId } from "./RequestId";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("<InlineNotice> (Spec 06.1 D12 — in-shell errors without a nested landmark)", () => {
  it("an error is an alert that shows its request id and a retry action", async () => {
    const onAction = vi.fn();
    render(
      <InlineNotice tone="error" requestId="req-123" actionLabel="Try again" onAction={onAction}>
        Couldn't log set — try again
      </InlineNotice>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't log set — try again");
    expect(screen.getByText(/req-123/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("a warning is an alert too", () => {
    render(<InlineNotice tone="warning">2 working sets are missing data.</InlineNotice>);
    expect(screen.getByRole("alert")).toHaveTextContent("2 working sets are missing data.");
  });

  it("info is a polite status, with no action and no request id unless given", () => {
    render(<InlineNotice>You already had a workout in progress — resumed it.</InlineNotice>);
    expect(screen.getByRole("status")).toHaveTextContent("resumed it");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByText(/Request ID/)).not.toBeInTheDocument();
  });

  it("renders no landmark of its own (it sits inside AppShell's <main>)", () => {
    const { container } = render(<InlineNotice tone="error">x</InlineNotice>);
    expect(container.querySelector("main, section, aside, nav, header")).toBeNull();
  });
});

describe("minor 816 — one failure notice, one label", () => {
  it("minor 816: only InlineNotice writes the request id's label, and no source says Reference:", () => {
    const sources = filesUnder(SRC, /\.tsx?$/).filter((path) => !path.includes(".test.") && !path.includes("/test/"));
    const texts = sources.map((path) => ({ path, text: readFileSync(path, "utf8") }));
    expect(texts.filter(({ text }) => text.includes("Request ID")).map(({ path }) => path)).toEqual([join(SRC, "ui/RequestId.tsx")]);
    expect(texts.filter(({ text }) => text.includes("Reference:")).map(({ path }) => path)).toEqual([]);
  });

  it("minor 816: testId goes on the notice, and RequestId draws the one label", () => {
    render(
      <InlineNotice tone="error" testId="t" requestId="req-1">
        x
      </InlineNotice>,
    );
    const notice = screen.getByTestId("t");
    expect(notice).toHaveAttribute("role", "alert");
    expect(notice).toHaveTextContent("xRequest ID: req-1");
    render(<RequestId id="req-2" testId="r" />);
    expect(screen.getByTestId("r")).toHaveTextContent("Request ID: req-2");
  });

  it("minor 816: the request id may break anywhere", () => {
    expect(cssRuleBody(readSource(import.meta.url, "./RequestId.module.css"), ".requestId")).toContain("overflow-wrap: anywhere");
  });
});
