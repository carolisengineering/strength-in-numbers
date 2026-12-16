import { describe, expect, it } from "vitest";
import { SIGINT_REPEAT_MS, STOP_EXIT, StopController } from "../src/node/stop.ts";

const NEXT_SAFE_POINT = "stopping k6 at the next safe point; Ctrl-C again after 2 s aborts it without a summary";
const WAIT = "cleanup is running and finishes on its own; wait for the result";
const WAIT_EARLY = "cleanup is running and finishes on its own";

function setup() {
  let ms = 1_000_000;
  const lines: string[] = [];
  const kills: string[] = [];
  const stop = new StopController({ now: () => new Date(ms), log: (line) => lines.push(line) });
  const child = { kill: (signal: "SIGINT") => void kills.push(signal) };
  return {
    stop,
    lines,
    kills,
    child,
    advance: (by: number) => {
      ms += by;
    },
  };
}

describe("refactor 2 PR 4b — StopController", () => {
  it("keeps the constants it took from runLoad", () => {
    expect(SIGINT_REPEAT_MS).toBe(2000);
    expect(STOP_EXIT).toEqual({ SIGTERM: 143, SIGHUP: 129 });
  });

  it("starts with no early stop and no exit override", () => {
    const { stop, lines } = setup();
    expect(stop.stoppedEarly).toBe(false);
    expect(stop.exitOverride).toBeUndefined();
    expect(lines).toEqual([]);
  });

  describe("before k6 starts", () => {
    it("a SIGINT stops the run early, said once however many arrive, with no exit override", () => {
      const { stop, lines } = setup();
      stop.handle("SIGINT");
      stop.handle("SIGINT");
      stop.handle("SIGINT");
      expect(lines).toEqual(["stopping before k6 starts (SIGINT); cleanup follows"]);
      expect(stop.stoppedEarly).toBe(true);
      expect(stop.exitOverride).toBeUndefined();
    });

    it("SIGTERM then SIGHUP: the first one's exit, 143 (review focus 2)", () => {
      const { stop, lines } = setup();
      stop.handle("SIGTERM");
      stop.handle("SIGHUP");
      expect(lines).toEqual(["stopping before k6 starts (SIGTERM); cleanup follows"]);
      expect(stop.stoppedEarly).toBe(true);
      expect(stop.exitOverride).toBe(143);
    });

    it("a SIGHUP alone makes the exit 129", () => {
      const { stop } = setup();
      stop.handle("SIGHUP");
      expect(stop.exitOverride).toBe(129);
    });

    it("a SIGINT then a SIGTERM: the SIGTERM still sets the exit to 143", () => {
      const { stop, lines } = setup();
      stop.handle("SIGINT");
      stop.handle("SIGTERM");
      expect(lines).toEqual(["stopping before k6 starts (SIGINT); cleanup follows"]);
      expect(stop.exitOverride).toBe(143);
    });
  });

  describe("while k6 runs", () => {
    it("the first SIGINT says the next safe point and forwards one SIGINT", () => {
      const { stop, lines, kills, child } = setup();
      stop.attach(child);
      stop.handle("SIGINT");
      expect(lines).toEqual([NEXT_SAFE_POINT]);
      expect(kills).toEqual(["SIGINT"]);
      expect(stop.stoppedEarly).toBe(false);
      expect(stop.exitOverride).toBeUndefined();
    });

    it("a SIGINT 1999 ms later does nothing; one at 2000 ms forwards again, silently (review focus 1)", () => {
      const { stop, lines, kills, child, advance } = setup();
      stop.attach(child);
      stop.handle("SIGINT");
      advance(1999);
      stop.handle("SIGINT");
      expect(kills).toEqual(["SIGINT"]);
      advance(1);
      stop.handle("SIGINT");
      expect(kills).toEqual(["SIGINT", "SIGINT"]);
      expect(lines).toEqual([NEXT_SAFE_POINT]);
    });

    it("the 2 s window runs from the last forwarded SIGINT, not the first", () => {
      const { stop, kills, child, advance } = setup();
      stop.attach(child);
      stop.handle("SIGINT");
      advance(2000);
      stop.handle("SIGINT");
      advance(1999);
      stop.handle("SIGINT");
      expect(kills).toEqual(["SIGINT", "SIGINT"]);
    });

    it("a first SIGTERM says k6 is stopping, forwards once and sets 143; later SIGTERM / SIGHUP never forward", () => {
      const { stop, lines, kills, child, advance } = setup();
      stop.attach(child);
      stop.handle("SIGTERM");
      expect(lines).toEqual(["stopping k6 (SIGTERM); cleanup and the result follow"]);
      expect(kills).toEqual(["SIGINT"]);
      expect(stop.exitOverride).toBe(143);
      advance(5000);
      stop.handle("SIGTERM");
      stop.handle("SIGHUP");
      expect(kills).toEqual(["SIGINT"]);
      expect(lines).toHaveLength(1);
      expect(stop.exitOverride).toBe(143);
    });

    it("a first SIGHUP says k6 is stopping and sets 129", () => {
      const { stop, lines, kills, child } = setup();
      stop.attach(child);
      stop.handle("SIGHUP");
      expect(lines).toEqual(["stopping k6 (SIGHUP); cleanup and the result follow"]);
      expect(kills).toEqual(["SIGINT"]);
      expect(stop.exitOverride).toBe(129);
    });

    it("a SIGINT then a SIGTERM: one forward, and the exit is still 143 (review focus 3)", () => {
      const { stop, lines, kills, child, advance } = setup();
      stop.attach(child);
      stop.handle("SIGINT");
      advance(5000);
      stop.handle("SIGTERM");
      expect(kills).toEqual(["SIGINT"]);
      expect(lines).toEqual([NEXT_SAFE_POINT]);
      expect(stop.exitOverride).toBe(143);
    });
  });

  describe("after k6 finished", () => {
    it("any signal says to wait, once; never forwards; never changes the exit (review focus 4)", () => {
      const { stop, lines, kills, child } = setup();
      stop.attach(child);
      stop.k6Finished();
      stop.handle("SIGINT");
      stop.handle("SIGTERM");
      stop.handle("SIGHUP");
      expect(lines).toEqual([WAIT]);
      expect(kills).toEqual([]);
      expect(stop.exitOverride).toBeUndefined();
    });

    it("after an early stop the wait line is the shorter one", () => {
      const { stop, lines, kills } = setup();
      stop.handle("SIGTERM");
      stop.k6Finished();
      stop.handle("SIGINT");
      stop.handle("SIGINT");
      expect(lines).toEqual(["stopping before k6 starts (SIGTERM); cleanup follows", WAIT_EARLY]);
      expect(kills).toEqual([]);
      expect(stop.exitOverride).toBe(143);
    });

    it("k6 never started (k6Finished without attach): a signal only says to wait", () => {
      const { stop, lines } = setup();
      stop.k6Finished();
      stop.handle("SIGHUP");
      expect(lines).toEqual([WAIT]);
      expect(stop.stoppedEarly).toBe(false);
      expect(stop.exitOverride).toBeUndefined();
    });

    it("a SIGINT forwarded while k6 ran, then signals after it finished: one wait line, the exit unchanged", () => {
      const { stop, lines, kills, child } = setup();
      stop.attach(child);
      stop.handle("SIGINT");
      stop.k6Finished();
      stop.handle("SIGTERM");
      stop.handle("SIGTERM");
      expect(lines).toEqual([NEXT_SAFE_POINT, WAIT]);
      expect(kills).toEqual(["SIGINT"]);
      expect(stop.exitOverride).toBeUndefined();
    });
  });

  it("handle can be passed on unbound", () => {
    const { stop, lines } = setup();
    const { handle } = stop;
    handle("SIGINT");
    expect(lines).toEqual(["stopping before k6 starts (SIGINT); cleanup follows"]);
  });
});
