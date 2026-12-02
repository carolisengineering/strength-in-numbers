import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { SearchInput } from "./SearchInput";
import styles from "./SearchInput.module.css";

function Controlled({ onChange, className }: { onChange: (value: string) => void; className?: string }) {
  const [value, setValue] = useState("");
  return (
    <SearchInput
      label="Search exercises"
      value={value}
      className={className}
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
    />
  );
}

describe("refactor PR 6b — SearchInput", () => {
  it("is a search box named by its label, with the label plus an ellipsis as its placeholder and the shared class", () => {
    render(<SearchInput label="Search exercises" value="" onChange={() => {}} />);
    const box = screen.getByRole("searchbox", { name: "Search exercises" });
    expect(box).toHaveAttribute("type", "search");
    expect(box).toHaveAttribute("placeholder", "Search exercises…");
    expect(box).toHaveClass(styles.search!);
  });

  it("calls onChange with the growing value as the lifter types", async () => {
    const onChange = vi.fn();
    render(<Controlled onChange={onChange} />);
    await userEvent.type(screen.getByRole("searchbox", { name: "Search exercises" }), "squat");
    expect(onChange.mock.calls.map(([value]) => value)).toEqual(["s", "sq", "squ", "squa", "squat"]);
    expect(screen.getByRole("searchbox")).toHaveValue("squat");
  });

  it("puts a caller's class beside the shared one", () => {
    render(<SearchInput label="Search exercises" value="" onChange={() => {}} className="callerWidth" />);
    const box = screen.getByRole("searchbox", { name: "Search exercises" });
    expect(box).toHaveClass(styles.search!, "callerWidth");
  });
});
