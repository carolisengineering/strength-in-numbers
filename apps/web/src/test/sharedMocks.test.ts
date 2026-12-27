import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { useAuth0 } from "@auth0/auth0-react";
import { describe, expect, it } from "vitest";

import { reportError } from "../observability/reportError";
import { enqueue, startTelemetry, stopTelemetry } from "../observability/telemetrySender";
import { track } from "../observability/track";
import { useScreenShown } from "../observability/useScreenShown";
import { registerVitals } from "../observability/vitals";
import { auth } from "./authStub";
import { observability } from "./observabilityStub";
import { importsOf, stripTsComments } from "./sourceScan";

// Refactor PR 11c: the setup file mocks these modules for every file. Each test below first checks it starts from the
// defaults, then changes them (state, calls and the spies' implementations), so whichever test runs after another,
// in any order, fails if a change leaks.

const startsFresh = () => {
  expect(auth.state.isAuthenticated).toBe(true);
  expect(auth.state.isLoading).toBe(false);
  expect(auth.state.logout).not.toHaveBeenCalled();
  expect(observability.track).not.toHaveBeenCalled();
  expect(observability.reportError).not.toHaveBeenCalled();
  // A thrower an earlier test left behind would throw here (the calls are checked first, so these two don't count).
  expect(() => observability.track("probe")).not.toThrow();
  expect(() => observability.reportError(undefined)).not.toThrow();
};

const leaveThrowers = () => {
  const leaked = () => {
    throw new Error("leaked");
  };
  observability.track.mockImplementation(leaked);
  observability.reportError.mockImplementation(leaked);
};

describe("the shared auth and observability mocks", () => {
  it("an import of the app's modules sees them", () => {
    startsFresh();
    expect(useAuth0()).toBe(auth.state);
    expect(track).toBe(observability.track);
    expect(reportError).toBe(observability.reportError);
  });

  it("13.2 AC27: the telemetry sender is the shared spies too, so no suite sends", () => {
    expect(startTelemetry).toBe(observability.startTelemetry);
    expect(stopTelemetry).toBe(observability.stopTelemetry);
    expect(enqueue).toBe(observability.enqueue);
    expect(registerVitals).toBe(observability.registerVitals);
    expect(useScreenShown).toBe(observability.useScreenShown);
  });

  it("a sign-out, a report and an implementation in one test …", () => {
    startsFresh();
    auth.state.isAuthenticated = false;
    auth.state.isLoading = true;
    auth.state.logout();
    track("profile_saved");
    reportError(new Error("x"), { source: "app", op: "boundary-root" });
    leaveThrowers();
  });

  it("… are gone in the next", () => {
    startsFresh();
    auth.state.isAuthenticated = false;
    reportError(undefined, { source: "app", op: "boundary-root" });
    track("profile_saved");
    leaveThrowers();
  });
});

describe("minor 959 — setup never loads a module it mocks", () => {
  it("minor 959: no import reached from setup.ts is a module setup mocks, or @auth0/auth0-react", () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), "..");
    const refused = new Set(
      ["observability/track.ts", "observability/reportError.ts", "observability/telemetrySender.ts", "observability/vitals.ts", "observability/useScreenShown.ts"].map((path) => join(src, path)),
    );
    const hits: string[] = [];
    const walked = new Set<string>();
    const queue = [join(src, "test/setup.ts")];
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (walked.has(file)) continue;
      walked.add(file);
      const source = stripTsComments(readFileSync(file, "utf8"));
      // Type-only imports too: under verbatimModuleSyntax `import { type A } from "x"` still loads x. `importsOf`
      // reads side-effect and dynamic imports as well (minor 1231).
      const specs = importsOf(source).map((i) => i.spec);
      const from = relative(src, file);
      for (const spec of specs) {
        if (spec === "@auth0/auth0-react") hits.push(`${from} → ${spec}`);
        if (!spec.startsWith(".")) continue;
        const base = resolve(dirname(file), spec.replace(/\?.*$/, ""));
        const target = [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx"), base].find(
          (path) => existsSync(path) && statSync(path).isFile(),
        );
        if (target === undefined) hits.push(`${from} → ${spec} (resolves to nothing)`);
        else if (refused.has(target)) hits.push(`${from} → ${spec}`);
        else if (/\.tsx?$/.test(target)) queue.push(target);
      }
    }
    expect(hits).toEqual([]);
    expect([...walked]).toContain(join(src, "storage/storage.ts"));
    expect([...walked]).toContain(join(src, "test/msw/server.ts"));
  });
});
