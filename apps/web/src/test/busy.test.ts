import { http, HttpResponse } from "msw";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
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

/** A real server on this machine: a request MSW lets through is counted and answered. */
async function withLiveServer(run: (url: string, hits: () => number) => Promise<void>) {
  let count = 0;
  const live = createServer((_request, response) => {
    count += 1;
    response.end("{}");
  });
  await new Promise<void>((resolve) => live.listen(0, "127.0.0.1", resolve));
  try {
    await run(`http://127.0.0.1:${(live.address() as AddressInfo).port}/v1/thing`, () => count);
  } finally {
    live.closeAllConnections();
    await new Promise((resolve) => live.close(resolve));
  }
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

  it("a request sent after its test ended is refused without an error, and never reaches the network", async () => {
    await withLiveServer(async (url, hits) => {
      resetBusy();
      // The console guard fails this test if anything is logged here.
      await expect(fetch(url)).rejects.toThrow();
      expect(hits()).toBe(0);
    });
  });

  it("a missing handler is an error, and the request never reaches the network", async () => {
    await withLiveServer(async (url, hits) => {
      expectConsoleError(`No MSW handler for GET ${url}`);
      await expect(fetch(url)).rejects.toThrow();
      expect(hits()).toBe(0);
    });
  });
});
