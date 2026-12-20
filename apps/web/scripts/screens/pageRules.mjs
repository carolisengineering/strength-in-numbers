// The screens harness's page rules, kept pure (no Playwright) so the unit tests can hold them
// (src/build/screensPageRules.test.ts).

/** A URL without its `#fragment`. */
export function withoutFragment(url) {
  const hash = url.indexOf("#");
  return hash === -1 ? url : url.slice(0, hash);
}

/**
 * Minor 1341: whether a main frame's navigation to `frameUrl` is the commit of the pending navigation request for
 * `requestUrl`. A pushState in the old document goes to another URL, so it must not use up the pending entry.
 */
export function commitsNavigation(frameUrl, requestUrl) {
  return withoutFragment(frameUrl) === withoutFragment(requestUrl);
}

/**
 * Minor 1342: whether a page at `href` should have Playwright's clock. Only an http(s) page on the app's own origin
 * does: not the first `about:blank`, a Chromium error page, or another origin.
 */
export function clockCountsPage(href, origin) {
  let url;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  return (url.protocol === "http:" || url.protocol === "https:") && url.origin === origin;
}
