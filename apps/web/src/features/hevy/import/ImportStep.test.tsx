import { render } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it } from "vitest";
import { ImportStep } from "./ImportStep";
import styles from "./ImportScreen.module.css";

/** Refactor PR 3a/3b — one frame for every Hevy import step: the section, its labelled heading, then the body. */
describe("ImportStep", () => {
  it("draws the section and heading every step drew, with the caller's ref on the focusable heading", () => {
    const ref = createRef<HTMLHeadingElement>();
    const { container } = render(
      <ImportStep title="Checking" headingRef={ref}>
        <p>body</p>
      </ImportStep>,
    );
    const section = container.firstElementChild!;
    expect(section.outerHTML).toBe(
      `<section class="${styles.step}" aria-labelledby="hevy-import-step">` +
        `<h2 class="${styles.stepTitle}" id="hevy-import-step" tabindex="-1">Checking</h2><p>body</p></section>`,
    );
    expect(ref.current).toBe(section.querySelector("h2"));
  });

  it("puts `before` ahead of the heading, inside the section", () => {
    const { container } = render(
      <ImportStep title="Before you import" headingRef={createRef()} before={<div data-testid="banner" />}>
        <p>body</p>
      </ImportStep>,
    );
    const section = container.firstElementChild!;
    expect([...section.children].map((c) => c.tagName)).toEqual(["DIV", "H2", "P"]);
  });
});
