import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real seam: a forced sign-out's report goes through the real `reportError` and the real sender.
vi.unmock("./reportError");

import { createApiClient, resetSignOutReportForTests } from "../api/client";
import { server } from "../test/msw/server";
import { installSender } from "./reportError";
import { createSentrySender } from "./sentryClient";

const BASE_URL = "https://api.test";
const DSN = "https://abc123def456@o4512625145413632.ingest.us.sentry.io/4512625760665600";
const lostSession = () => Promise.reject(Object.assign(new Error("x"), { error: "login_required" }));

let order: string[];

function client(getToken: () => Promise<string>) {
  return createApiClient({ baseUrl: BASE_URL, appEnv: "staging", getToken, onAuthLost: () => order.push("onAuthLost") });
}

beforeEach(() => {
  order = [];
  resetSignOutReportForTests();
});

afterEach(() => {
  installSender(null);
  resetSignOutReportForTests();
});

const installRealSender = () => {
  const ingest = vi.fn(async () => {
    order.push("fetch ingest");
    return new Response("{}", { status: 200 });
  });
  const send = createSentrySender({ VITE_APP_ENV: "staging", VITE_SENTRY_DSN: DSN }, { fetch: ingest as unknown as typeof fetch, origin: "https://app.example", commit: "" });
  if (send === null) throw new Error("expected a sender");
  installSender(send);
  return ingest;
};

describe("Spec 13.1 AC24 — a forced sign-out's report has left before the page unloads", () => {
  it("a lost session: the request to Sentry starts before onAuthLost", async () => {
    installRealSender();
    await client(lostSession).get("/v1/me").catch(() => undefined);
    expect(order).toEqual(["fetch ingest", "onAuthLost"]);
  });

  it("a second 401: the request to Sentry starts before onAuthLost", async () => {
    server.use(http.get(`${BASE_URL}/v1/me`, () => new HttpResponse(null, { status: 401 })));
    installRealSender();
    await client(() => Promise.resolve("token")).get("/v1/me").catch(() => undefined);
    expect(order).toEqual(["fetch ingest", "onAuthLost"]);
  });
});

describe("Spec 13.1 Review focus 3 — a sender that throws never stops the sign-out", () => {
  it("onAuthLost is still called, once", async () => {
    installSender(() => {
      throw new Error("sender broke");
    });
    await client(lostSession).get("/v1/me").catch(() => undefined);
    expect(order).toEqual(["onAuthLost"]);
  });
});
