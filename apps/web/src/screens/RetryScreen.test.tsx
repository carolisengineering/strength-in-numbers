import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { RetryScreen } from "./RetryScreen";

describe("minor 816 — the retry screen is on the front door", () => {
  it("minor 816: heading, sentence, Request ID and a primary Try again", async () => {
    const onRetry = vi.fn();
    const { container } = render(<RetryScreen onRetry={onRetry} requestId="req-1" />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Couldn't reach the server");
    expect(screen.getByText("Check your connection and try again.")).toBeInTheDocument();
    const name = container.querySelector('p[aria-hidden="true"]');
    expect(name).toHaveTextContent("Strength in Numbers");
    expect(screen.getByTestId("retry-request-id")).toHaveTextContent("Request ID: req-1");
    const tryAgain = screen.getByRole("button", { name: "Try again" });
    expect(tryAgain).toHaveAttribute("data-variant", "primary");
    await userEvent.setup().click(tryAgain);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("minor 816: no request id, no line", () => {
    render(<RetryScreen onRetry={() => {}} />);
    expect(screen.queryByTestId("retry-request-id")).toBeNull();
  });
});

describe("minor 1189 — Try again shows its re-read", () => {
  it("minor 1189: busy makes Try again disabled and aria-busy", () => {
    const { rerender } = render(<RetryScreen onRetry={vi.fn()} busy />);
    const button = screen.getByRole("button", { name: "Try again" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");

    rerender(<RetryScreen onRetry={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  });
});
