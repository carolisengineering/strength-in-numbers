import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { outlivedItsTest, resetBusy, startBusy } from "./busy";
import { expectConsoleError } from "./consoleGuard";
import { server } from "./msw/server";

const URL = "https://api.example.test/v1/thing?page=1";

/** A handler that answers only once `release` is called. */
function held() {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  server.use(
    http.get("https://api.example.test/v1/thing", async () => {
      await gate;
      return HttpResponse.json({});
    }),
  );
  return release;
}

describe("outlivedItsTest (refactor 2 PR 8c)", () => {
  it("is true for a request still waiting when its test ended, until it is answered", async () => {
    const release = held();
    const answer = fetch(URL);
    expect(outlivedItsTest(new Request(URL))).toBe(false);
    resetBusy(); // this test "ends"
    expect(outlivedItsTest(new Request(URL))).toBe(true);
    expect(outlivedItsTest(new Request(URL, { method: "DELETE" }))).toBe(false);
    release();
    await answer;
    expect(outlivedItsTest(new Request(URL))).toBe(false);
  });

  it("is false when the running test is waiting for the same request", async () => {
    const release = held();
    const old = fetch(URL);
    resetBusy();
    startBusy(); // the next test
    const mine = fetch(URL);
    expect(outlivedItsTest(new Request(URL))).toBe(false);
    release();
    await Promise.all([old, mine]);
  });

  it("a request sent after its test ended is refused without MSW's error; the next test's missing handler is still an error", async () => {
    resetBusy();
    // The console guard fails this test if MSW logs here.
    const late = await fetch(URL).catch((error: unknown) => error);
    expect(late instanceof Response ? late.status : 0).not.toBe(200);
    startBusy();
    expectConsoleError("intercepted a request without a matching request handler");
    await expect(fetch(URL)).rejects.toThrow();
  });
});
