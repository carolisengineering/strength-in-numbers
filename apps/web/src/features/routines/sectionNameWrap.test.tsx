import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { markupOf } from "../../test/markup";
import { cssRuleBody, readSource } from "../../test/sourceScan";
import { SessionSectionHeading } from "../workouts/SessionSectionHeading";
import { SectionHeader } from "./SectionHeader";

const editorCss = readSource(import.meta.url, "./Sections.module.css");
const sessionCss = readSource(import.meta.url, "../workouts/SessionSectionHeading.module.css");
const noop = () => {};

describe("#452 — a section name wraps its button under it before a word breaks", () => {
  it("both rows wrap, and each name grows from 0 with its longest word as its minimum (#452)", () => {
    for (const row of [cssRuleBody(editorCss, ".titleRow"), cssRuleBody(sessionCss, ".row")]) {
      expect(row).toMatch(/flex-wrap:\s*wrap/);
    }
    for (const name of [cssRuleBody(editorCss, ".heading"), cssRuleBody(sessionCss, ".name")]) {
      expect(name).toMatch(/flex:\s*1 1 0\s*;/);
      expect(name).toMatch(/max-width:\s*100%/);
      expect(name).not.toMatch(/min-width:\s*0\s*;/);
    }
    for (const text of [cssRuleBody(editorCss, ".nameButton"), cssRuleBody(sessionCss, ".name")]) {
      expect(text).toMatch(/overflow-wrap:\s*break-word/);
      expect(text).not.toMatch(/overflow-wrap:\s*anywhere/);
    }
  });

  it("the editor's name text, a flex item inside the button, may shrink below its longest word, so a word wider than the row breaks (#452 review)", () => {
    expect(cssRuleBody(editorCss, ".nameText")).toMatch(/min-width:\s*0\s*;/);
    const { container } = render(
      <SectionHeader
        name="Supercalifragilisticexpialidocious"
        notes=""
        timer={null}
        index={0}
        count={1}
        headingId="h"
        error={null}
        errorId="e"
        registerMain={noop}
        onOpen={noop}
        onMoveUp={noop}
        onMoveDown={noop}
        onDelete={noop}
      />,
    );
    expect(container.querySelector("[data-section-name]")?.className).toMatch(/nameText/);
  });

  it("the editor's and the session's names carry the harness hook, stripped from markup (#452)", () => {
    const views = [
      render(
        <SectionHeader
          name="Accessories"
          notes=""
          timer={null}
          index={0}
          count={2}
          headingId="h"
          error={null}
          errorId="e"
          registerMain={noop}
          onOpen={noop}
          onMoveUp={noop}
          onMoveDown={noop}
          onDelete={noop}
        />,
      ),
      render(<SessionSectionHeading id="s1" heading="Accessories" notes={null} onEdit={noop} />),
      render(<SessionSectionHeading id="s2" heading="Accessories" notes={null} />),
    ];
    for (const { container } of views) {
      expect(container.querySelector("[data-section-name]")?.textContent).toBe("Accessories");
      expect(markupOf(container.firstElementChild!)).not.toContain("data-section-name");
    }
  });
});
