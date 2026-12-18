import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

describe("Spec 13.1 AC6 — a failed boot still exits 1 while the flush is stuck (Review focus 1)", () => {
  it("the tracker's flush timer holds the process until exit(1)", () => {
    const r = spawnSync(process.execPath, ["--import", "tsx", "test/unit/error-tracking/fixtures/stuck-flush.ts"], {
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
      timeout: 30_000,
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(1);
  }, 60_000);
});
