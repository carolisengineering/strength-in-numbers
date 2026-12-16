import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { isRunDirectly, logOwnerRefusal, ownerClient, ownerRefusalLine, parseUserFlag, stdIo, withOwnedClient } from "../../src/cli-support.js";

/** Refactor PR 4 — the pieces the five owner commands wrote out each time, one definition each. */
const UUID = "0190f6c2-0000-7000-8000-000000000001";
const UUID2 = "0190f6c2-0000-7000-8000-000000000002";

describe("isRunDirectly", () => {
  it("is true only for the file node was started with", () => {
    const argv1 = process.argv[1];
    try {
      const here = fileURLToPath(import.meta.url);
      process.argv[1] = here;
      expect(isRunDirectly(import.meta.url)).toBe(true);
      expect(isRunDirectly(pathToFileURL("/somewhere/else.js").href)).toBe(false);
      process.argv[1] = "";
      expect(isRunDirectly(import.meta.url)).toBe(false);
    } finally {
      process.argv[1] = argv1!;
    }
  });
});

describe("parseUserFlag", () => {
  it("reads --user <id> and --user=<id>, saying where the loop goes next", () => {
    expect(parseUserFlag(["--user", UUID, "--x"], 0, false)).toEqual({ ok: true, userId: UUID, next: 1 });
    expect(parseUserFlag([`--user=${UUID}`], 0, false)).toEqual({ ok: true, userId: UUID, next: 0 });
  });

  it("refuses --user with nothing after it, or not a uuid, with today's words", () => {
    expect(parseUserFlag(["--user"], 0, false)).toEqual({ ok: false, error: "--user needs a user id (uuid)" });
    expect(parseUserFlag(["--user=nope"], 0, false)).toEqual({ ok: false, error: "--user needs a user id (uuid)" });
  });

  it("refuses a second --user before looking at its value, as both loops did", () => {
    expect(parseUserFlag(["--user", UUID, "--user", UUID2], 2, true)).toEqual({ ok: false, error: "--user given more than once" });
    expect(parseUserFlag(["--user"], 0, true)).toEqual({ ok: false, error: "--user given more than once" });
  });
});

describe("owner refusals", () => {
  it("logs the pino commands' line: the fields when there are any, else the bare error", () => {
    const log = { error: vi.fn() };
    logOwnerRefusal(log, { ok: false, error: "no url", fields: { error_class: "TypeError", reason: "x" } });
    logOwnerRefusal(log, { ok: false, error: "no url" });
    expect(log.error.mock.calls).toEqual([[{ error_class: "TypeError", reason: "x" }, "no url"], ["no url"]]);
  });

  it("gives the plain-text commands' line, with the detail when there is one", () => {
    expect(ownerRefusalLine({ ok: false, error: "no url" })).toBe("no url");
    expect(ownerRefusalLine({ ok: false, error: "bad url", detail: "<redacted>" })).toBe("bad url: <redacted>");
  });
});

describe("withOwnedClient", () => {
  const client = () => ({ $disconnect: vi.fn(async () => {}) });

  it("makes, uses and disconnects its own client", async () => {
    const made = client();
    const make = vi.fn(() => made);
    await expect(withOwnedClient(make, "url", {}, async (c) => (c === made ? "used" : "other"))).resolves.toBe("used");
    expect(make).toHaveBeenCalledWith("url");
    expect(made.$disconnect).toHaveBeenCalledTimes(1);
  });

  it("disconnects its own client when fn throws, and rethrows the same error", async () => {
    const made = client();
    const boom = new Error("boom");
    await expect(withOwnedClient(() => made, "url", {}, async () => Promise.reject(boom))).rejects.toBe(boom);
    expect(made.$disconnect).toHaveBeenCalledTimes(1);
  });

  it("rethrows fn's error, not the disconnect's, when both fail (final review)", async () => {
    const boom = new Error("the real failure");
    const made = { $disconnect: vi.fn(async () => Promise.reject(new Error("disconnect failed"))) };
    await expect(withOwnedClient(() => made, "url", {}, async () => Promise.reject(boom))).rejects.toBe(boom);
    expect(made.$disconnect).toHaveBeenCalledTimes(1);
  });

  it("still surfaces a disconnect failure after a success", async () => {
    const made = { $disconnect: vi.fn(async () => Promise.reject(new Error("disconnect failed"))) };
    await expect(withOwnedClient(() => made, "url", {}, async () => "ok")).rejects.toThrow("disconnect failed");
  });

  it("never disconnects an injected client, even when fn throws", async () => {
    const injected = client();
    const make = vi.fn(client);
    await expect(withOwnedClient(make, "url", { makePrisma: () => injected }, async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(make).not.toHaveBeenCalled();
    expect(injected.$disconnect).not.toHaveBeenCalled();
  });
});

describe("refactor 2 PR 5 §2.2 — the commands' shared out / err and owner client", () => {
  it("stdIo.out writes the text as is to stdout, and nothing to stderr", () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      stdIo.out("x\n");
      expect(out).toHaveBeenCalledTimes(1);
      expect(out).toHaveBeenCalledWith("x\n");
      expect(err).not.toHaveBeenCalled();
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
  });

  it("stdIo.err writes the text as is to stderr, and nothing to stdout", () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      stdIo.err("y\n");
      expect(err).toHaveBeenCalledTimes(1);
      expect(err).toHaveBeenCalledWith("y\n");
      expect(out).not.toHaveBeenCalled();
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
  });

  it("ownerClient is a factory of the database URL alone", () => {
    expect(typeof ownerClient).toBe("function");
    expect(ownerClient.length).toBe(1);
  });
});
