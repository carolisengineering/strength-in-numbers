import { describe, expect, it } from "vitest";

import { clockCountsPage, commitsNavigation, withoutFragment } from "../../scripts/screens/pageRules.mjs";

describe("minor 1341 — a commit drops the old page's requests only for its own navigation", () => {
  it("the pending request's URL, with or without a fragment, is its commit", () => {
    expect(commitsNavigation("http://x/app#top", "http://x/app")).toBe(true);
    expect(commitsNavigation("http://x/app?b=1", "http://x/app?b=1")).toBe(true);
  });

  it("a pushState in the old document is another URL, so it uses up nothing", () => {
    expect(commitsNavigation("http://x/app/workouts", "http://x/app")).toBe(false);
  });

  it("withoutFragment drops only the fragment", () => {
    expect(withoutFragment("http://x/a?q=1#f")).toBe("http://x/a?q=1");
    expect(withoutFragment("http://x/a")).toBe("http://x/a");
  });
});

describe("minor 1342 — only an app page can be missing the clock", () => {
  const origin = "http://localhost:5287";

  it("a page on the app's origin counts", () => {
    expect(clockCountsPage("http://localhost:5287/app", origin)).toBe(true);
  });

  it("the first blank page, a Chromium error page and another origin don't", () => {
    expect(clockCountsPage("about:blank", origin)).toBe(false);
    expect(clockCountsPage("chrome-error://chromewebdata/", origin)).toBe(false);
    expect(clockCountsPage("https://api.hevyapp.com/x", origin)).toBe(false);
    expect(clockCountsPage("not a url", origin)).toBe(false);
  });
});
