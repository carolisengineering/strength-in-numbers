import { act, render, screen } from "@testing-library/react";
import { useState } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it } from "vitest";

import { auth } from "../test/authStub";
import { observability } from "../test/observabilityStub";
import { Callback } from "./Callback";

function renderAt(path: string) {
  const router = createMemoryRouter([{ path: "/callback", element: <Callback /> }, { path: "/", element: <p>home</p> }], { initialEntries: [path] });
  return render(<RouterProvider router={router} />);
}
const reports = () => observability.reportError.mock.calls;

describe("refactor 2 PR 3b §4.3 — a failed sign-in at /callback is reported with an allow-listed code", () => {
  it("an SDK error whose code is access_denied reports callback / access_denied once, and the screen is unchanged", () => {
    const error = Object.assign(new Error("Access denied by rule"), { error: "access_denied" });
    auth.state.error = error;
    const router = createMemoryRouter([{ path: "/callback", element: <Callback /> }], { initialEntries: ["/callback"] });
    const { rerender } = render(<RouterProvider router={router} />);
    rerender(<RouterProvider router={router} />); // a re-render is not a new failure
    expect(screen.getByRole("heading", { name: "Couldn't sign you in." })).toBeInTheDocument();
    expect(screen.getByText("Details: Access denied by rule")).toBeInTheDocument();
    expect(reports()).toEqual([[error, { source: "auth", op: "callback", code: "access_denied" }]]);
  });

  it("only ?error=weird_thing in the URL reports code other, never the description", () => {
    renderAt("/callback?error=weird_thing&error_description=Anything%20at%20all");
    expect(screen.getByText("Details: Anything at all")).toBeInTheDocument();
    expect(reports()).toHaveLength(1);
    const [reported, context] = reports()[0] as [unknown, unknown];
    expect(reported).toBeInstanceOf(Error);
    expect((reported as Error).message).not.toContain("Anything");
    expect(context).toEqual({ source: "auth", op: "callback", code: "other" });
  });

  it("an allow-listed ?error= code passes through", () => {
    renderAt("/callback?error=login_required");
    expect(reports()[0]?.[1]).toEqual({ source: "auth", op: "callback", code: "login_required" });
  });

  it("a callback in flight or with nothing to exchange reports nothing", () => {
    renderAt("/callback?code=abc&state=xyz");
    expect(reports()).toEqual([]);
  });
});

describe("refactor 2 PR 3b-1 code review — one failure, one report, even if rendered while the SDK loads", () => {
  it("an ?error= seen while the SDK is still loading waits for the SDK's error, and reports it once", () => {
    auth.state.isLoading = true;
    let rerender!: () => void;
    function Host() {
      const [, setTick] = useState(0);
      rerender = () => setTick((n) => n + 1);
      return <Callback />;
    }
    const router = createMemoryRouter([{ path: "/callback", element: <Host /> }], { initialEntries: ["/callback?error=access_denied&state=xyz"] });
    render(<RouterProvider router={router} />);
    expect(reports()).toEqual([]);
    const error = Object.assign(new Error("Access denied"), { error: "access_denied" });
    auth.state.isLoading = false;
    auth.state.error = error;
    act(() => rerender());
    act(() => rerender()); // a later render is not a new failure
    expect(reports()).toEqual([[error, { source: "auth", op: "callback", code: "access_denied" }]]);
  });
});
