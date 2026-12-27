import { describe, expect, it } from "vitest";
import { buildTestApp } from "../helpers/build-test-app.js";

describe("13.2 AC17 — the telemetry route is published", () => {
  it("lists POST /v1/telemetry with its body and its answers", async () => {
    const { app } = await buildTestApp();
    await app.ready();
    const doc = (await app.inject({ method: "GET", url: "/openapi.json" })).json();
    expect(Object.keys(doc.paths["/v1/telemetry"])).toEqual(["post"]);
    const op = doc.paths["/v1/telemetry"].post;
    const body = op.requestBody.content["application/json"].schema;
    expect(Object.keys(body.properties).sort()).toEqual(["events", "vitals"]);
    for (const code of ["204", "401", "413", "415", "422", "429"]) expect(Object.keys(op.responses), code).toContain(code);
    await app.close();
  });
});
