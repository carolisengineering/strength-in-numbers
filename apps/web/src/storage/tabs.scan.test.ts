import { describe, expect, it } from "vitest";

import { stripTsComments } from "../test/sourceScan";

const sources = import.meta.glob(["../**/*.ts", "../**/*.tsx", "!../**/*.test.ts", "!../**/*.test.tsx", "!../test/**"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

describe("06.6 AC29 — the tab seams stay in one place", () => {
  it("only storage/tabs.ts names navigator.locks or BroadcastChannel", () => {
    const naming = Object.entries(sources)
      .filter(([, text]) => /navigator\s*\.\s*locks|\bBroadcastChannel\b/.test(stripTsComments(text)))
      .map(([path]) => path);
    expect(naming).toEqual(["./tabs.ts"]);
  });
});
