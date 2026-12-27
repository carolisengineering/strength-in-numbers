import { afterEach, describe, expect, it } from "vitest";

import { resetDesktop, setDesktop } from "../test/desktop";
import { formFactor } from "./formFactor";

afterEach(() => resetDesktop());

describe("13.2 AC25 — the form factor", () => {
  it("is phone where there is no matchMedia (jsdom), and below 64rem", () => {
    expect(formFactor()).toBe("phone");
    setDesktop(false);
    expect(formFactor()).toBe("phone");
  });

  it("is desktop at 64rem and wider", () => {
    setDesktop(true);
    expect(formFactor()).toBe("desktop");
  });
});
