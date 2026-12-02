import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { RecordsLoadFailure } from "./RecordsLoadFailure";

describe("refactor PR 6a — RecordsLoadFailure", () => {
  it("renders nothing when the query has not failed", () => {
    const { container } = render(<RecordsLoadFailure query={{ isError: false, refetch: vi.fn() }} requestId={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("says the records couldn't load, with the request id", () => {
    render(<RecordsLoadFailure query={{ isError: true, refetch: vi.fn() }} requestId="req-7" />);
    expect(screen.getByText("Couldn't load records")).toBeInTheDocument();
    expect(screen.getByText(/req-7/)).toBeInTheDocument();
  });

  it("Try again refetches once", async () => {
    const refetch = vi.fn();
    render(<RecordsLoadFailure query={{ isError: true, refetch }} requestId={null} />);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
