import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/node/args.ts";
import { UsageError } from "../src/node/usage-error.ts";

describe("parseArgs", () => {
  it("run gym on local, with defaults", () => {
    expect(parseArgs(["run", "gym", "--target", "local"])).toEqual({
      cmd: "run",
      type: "gym",
      target: "local",
      dryRun: false,
      push: 1,
      allowUnpassedPush: false,
      metricsOutput: true,
    });
  });

  it("run push with a factor, a dry run, lifters and dev-only step and hold overrides", () => {
    expect(
      parseArgs(["run", "push", "--target", "local", "--push", "4", "--dry-run", "--lifters", "3", "--steps", "1,2,3", "--hold-scale", "0.05"]),
    ).toMatchObject({ cmd: "run", type: "push", push: 4, dryRun: true, lifters: 3, steps: [1, 2, 3], holdScale: 0.05 });
  });

  it("push needs a factor above 1; gym and burst refuse one", () => {
    expect(() => parseArgs(["run", "push", "--target", "local"])).toThrow(/--push/);
    expect(() => parseArgs(["run", "gym", "--target", "local", "--push", "2"])).toThrow(/--push/);
  });

  it("minor 859: --push Infinity and 1e400 are refused before any setup", () => {
    for (const v of ["Infinity", "1e400"]) expect(() => parseArgs(["run", "push", "--target", "local", "--push", v]), v).toThrow(/--push/);
  });

  it("AC6 — an unknown target fails with the list", () => {
    expect(() => parseArgs(["run", "gym", "--target", "nowhere"])).toThrow('Unknown target "nowhere"; use one of local, staging, prod');
  });

  it("Phase B — staging parses for every command", () => {
    expect(parseArgs(["run", "gym", "--target", "staging"])).toMatchObject({ cmd: "run", type: "gym", target: "staging" });
    expect(parseArgs(["cleanup", "--target", "staging"])).toEqual({ cmd: "cleanup", target: "staging" });
    expect(parseArgs(["seed", "--target", "staging", "--lifters", "3"])).toEqual({ cmd: "seed", target: "staging", lifters: 3 });
  });

  it("the dev-only --steps and --hold-scale are local only", () => {
    expect(() => parseArgs(["run", "gym", "--target", "staging", "--steps", "1,2"])).toThrow();
  });

  it("cleanup and seed take a target and an optional lifter count", () => {
    expect(parseArgs(["cleanup", "--target", "local", "--lifters", "5"])).toEqual({ cmd: "cleanup", target: "local", lifters: 5 });
    expect(parseArgs(["seed", "--target", "local"])).toEqual({ cmd: "seed", target: "local" });
  });

  it("rejects unknown commands, run types and flags", () => {
    expect(() => parseArgs(["launch"])).toThrow(/usage/);
    expect(() => parseArgs(["run", "sprint", "--target", "local"])).toThrow(/gym, push or burst/);
    expect(() => parseArgs(["run", "gym", "--target", "local", "--fast"])).toThrow(/--fast/);
    expect(() => parseArgs(["run", "gym", "--target", "local", "--lifters", "0"])).toThrow(/--lifters/);
  });
});

describe("refactor 2 PR 4a §2.4 — a mistyped command is a UsageError (exit 2), with its message unchanged", () => {
  it.each([
    ["no run type", ["run"], /^run type must be gym, push or burst/],
    ["an unknown flag", ["run", "gym", "--target", "local", "--nope"], /^unknown flag --nope/],
    ["--push 1", ["run", "push", "--target", "local", "--push", "1"], /^--push needs a factor above 1/],
    ["no command", [], /^usage: loadtest/],
    ["no target", ["cleanup"], /^--target is required/],
    ["an unknown target", ["seed", "--target", "nowhere"], /^Unknown target "nowhere"/],
    ["a bad --lifters", ["seed", "--target", "local", "--lifters", "0"], /^--lifters needs a whole number/],
    ["--steps off local", ["run", "gym", "--target", "staging", "--steps", "1"], /^--steps and --hold-scale are for local checks only/],
    ["setup-accounts with an unknown flag", ["setup-accounts", "--nope"], /^unknown flag --nope/],
  ])("%s", (_name, argv, message) => {
    let thrown: unknown;
    try {
      parseArgs(argv);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(UsageError);
    expect((thrown as Error).message).toMatch(message);
  });
});
