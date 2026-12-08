import { render, screen } from "@testing-library/react";
import { createRef } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";

import { cssRuleBody, readSource } from "../test/sourceScan";
import styles from "./Button.module.css";
import { ButtonLink } from "./ButtonLink";

describe("minor 824 — a router link drawn as the secondary Button", () => {
  it("minor 824: Button's own classes, not a copy", () => {
    render(
      <MemoryRouter>
        <ButtonLink to="/x">Go</ButtonLink>
      </MemoryRouter>,
    );
    const link = screen.getByRole("link", { name: "Go" });
    expect(link.classList.contains(styles.button!)).toBe(true);
    expect(link.classList.contains(styles.secondary!)).toBe(true);
    expect(link.classList.contains(styles.link!)).toBe(true);
    expect(link).toHaveAttribute("data-variant", "secondary");
    expect(link).toHaveAttribute("href", "/x");
  });

  it("Review Focus 5: ref reaches the anchor", () => {
    const ref = createRef<HTMLAnchorElement>();
    render(
      <MemoryRouter>
        <ButtonLink ref={ref} to="/x">
          Go
        </ButtonLink>
      </MemoryRouter>,
    );
    expect(ref.current).toBe(screen.getByRole("link", { name: "Go" }));
  });

  it("minor 824: the link rule only takes the underline away", () => {
    const body = cssRuleBody(readSource(import.meta.url, "./Button.module.css"), ".link").trim().replace(/;$/, "");
    expect(body).toBe("text-decoration: none");
  });
});
