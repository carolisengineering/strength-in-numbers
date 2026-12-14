import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

const saveBlob = vi.hoisted(() => vi.fn());
vi.mock("../../account/saveBlob", () => ({ saveBlob }));

import { observability } from "../../../test/observabilityStub";
import { DoneStep } from "./DoneStep";
import { initialImportState, type ImportState } from "./importSession";
import { DOWNLOAD_REPORT, REPORT_DOWNLOAD_FAILED } from "./messages";
import { describeError } from "../../../observability/describeError";

const DONE: ImportState = { ...initialImportState, step: "done", read: { workouts: [] } as unknown as ImportState["read"] };

function setup() {
  render(
    <MemoryRouter>
      <DoneStep state={DONE} zone="UTC" onRetryFinish={vi.fn()} headingRef={createRef<HTMLHeadingElement>()} />
    </MemoryRouter>,
  );
  return { tap: () => userEvent.click(screen.getByRole("button", { name: DOWNLOAD_REPORT })) };
}

const blocked = () => {
  throw new Error("blocked");
};

beforeEach(() => {
  saveBlob.mockReset();
});

describe("refactor 2 F §2.4 — a blocked report download", () => {
  it("the approved copy, exact", () => {
    expect(REPORT_DOWNLOAD_FAILED).toBe("Couldn't download the report. Try again.");
  });

  it("a blocked download shows the line and is reported", async () => {
    saveBlob.mockImplementation(blocked);
    const { tap } = setup();
    expect(screen.queryByRole("alert")).toBeNull();
    await tap();
    expect(screen.getByRole("alert")).toHaveTextContent(REPORT_DOWNLOAD_FAILED);
    expect(observability.reportError).toHaveBeenCalledTimes(1);
    const [fault, tags] = observability.reportError.mock.calls[0] as [Error, Record<string, unknown>];
    // Refactor 2 PR 3a §3.4: the thrown error goes out as itself under hevy; §3.1: its description drops the message.
    expect(tags).toEqual({ source: "hevy", op: "import-report" });
    expect(describeError(fault)).toEqual({ thrown: "Error", frames: expect.any(String) });
  });

  it("the next tap works and the line goes", async () => {
    saveBlob.mockImplementationOnce(blocked);
    const { tap } = setup();
    await tap();
    expect(screen.getByRole("alert")).toHaveTextContent(REPORT_DOWNLOAD_FAILED);
    await tap();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(saveBlob).toHaveBeenCalledTimes(2);
    expect(observability.reportError).toHaveBeenCalledTimes(1);
  });

  it("a second blocked tap draws a new alert, so it is heard again", async () => {
    saveBlob.mockImplementation(blocked);
    const { tap } = setup();
    await tap();
    const first = screen.getByRole("alert");
    await tap();
    const second = screen.getByRole("alert");
    expect(second).toHaveTextContent(REPORT_DOWNLOAD_FAILED);
    expect(second).not.toBe(first);
  });
});
