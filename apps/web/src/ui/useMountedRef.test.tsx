import { StrictMode, type RefObject } from "react";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useMountedRef } from "./useMountedRef";

function Probe({ seen }: { seen: { atRender: boolean[]; ref: RefObject<boolean> | null } }) {
  const mounted = useMountedRef();
  seen.atRender.push(mounted.current);
  seen.ref = mounted;
  return null;
}

describe("refactor 2 PR 7 — useMountedRef", () => {
  it("is false during the first render, true once mounted, false after unmount", () => {
    const seen = { atRender: [] as boolean[], ref: null as RefObject<boolean> | null };
    const { unmount } = render(<Probe seen={seen} />);
    expect(seen.atRender[0]).toBe(false);
    expect(seen.ref!.current).toBe(true);
    unmount();
    expect(seen.ref!.current).toBe(false);
  });

  it("is true after StrictMode's double effect (mount, cleanup, mount again) (Review focus 4)", () => {
    const seen = { atRender: [] as boolean[], ref: null as RefObject<boolean> | null };
    const { unmount } = render(
      <StrictMode>
        <Probe seen={seen} />
      </StrictMode>,
    );
    expect(seen.ref!.current).toBe(true);
    unmount();
    expect(seen.ref!.current).toBe(false);
  });
});
