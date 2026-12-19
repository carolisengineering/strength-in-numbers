import { describe, expect, it } from "vitest";
import { z } from "zod";

import { ApiError, PROBLEM_BASE } from "../api/problem";
import { HevyError } from "../features/hevy/client/hevyErrors";
import { HOSTILE_ERRORS } from "../test/hostileErrors";
import { describeError, FRAME_PATTERN, SAFARI_FRAME_PATTERN } from "./describeError";

const RID = "0192a1b2-0000-7000-8000-00000000c0de";
const json = (value: unknown): string => JSON.stringify(value);

describe("refactor 2 PR 3a §3.1 — describeError", () => {
  it("an ApiError under the app's problem base: kind, status, slug and request id", () => {
    const error = new ApiError({ status: 409, type: `${PROBLEM_BASE}routine-limit`, title: "Limit", requestId: RID });
    expect(describeError(error)).toEqual({ kind: "unknown", status: 409, slug: "routine-limit", request_id: RID });
  });

  it("a problem type on another origin is `other`; about:blank passes; a request id that isn't one is dropped", () => {
    const foreign = new ApiError({ status: 400, type: "https://evil.example/x?token=abc", title: "x", requestId: RID });
    expect(describeError(foreign)).toMatchObject({ slug: "other" });
    expect(json(describeError(foreign))).not.toContain("evil");
    const blank = new ApiError({ status: 400, type: "about:blank", title: "x", requestId: RID });
    expect(describeError(blank)).toMatchObject({ slug: "about:blank" });
    const badId = new ApiError({ status: 400, type: "about:blank", title: "x", requestId: "not an id <script>" });
    expect(describeError(badId)).not.toHaveProperty("request_id");
  });

  it("a slug that isn't plain lowercase words is `other`", () => {
    const odd = new ApiError({ status: 400, type: `${PROBLEM_BASE}Has Spaces!`, title: "x", requestId: RID });
    expect(describeError(odd)).toMatchObject({ slug: "other" });
  });

  it("a network ApiError never carries its cause", () => {
    const error = ApiError.network(RID, new TypeError("https://api/x?token=SECRET"));
    const description = describeError(error);
    expect(description).toMatchObject({ kind: "network", status: 0 });
    expect(json(description)).not.toContain("SECRET");
  });

  it("a 422 never carries its field errors", () => {
    const error = new ApiError({
      status: 422,
      type: `${PROBLEM_BASE}validation-error`,
      title: "Invalid",
      requestId: RID,
      errors: [{ path: "name", message: "Bench Press!!" }],
    });
    const text = json(describeError(error));
    expect(text).not.toContain("name");
    expect(text).not.toContain("Bench");
  });

  it("a HevyError is its kind", () => {
    expect(describeError(new HevyError("bad_key"))).toEqual({ thrown: "HevyError", hevy_kind: "bad_key" });
  });

  it("a ZodError is its issue count, never a path or message", () => {
    const parsed = z.object({ secretField: z.string(), other: z.number() }).safeParse({});
    expect(parsed.success).toBe(false);
    const description = describeError(parsed.error);
    expect(description).toEqual({ thrown: "ZodError", issue_count: 2 });
    expect(json(description)).not.toContain("secretField");
  });

  it("any other Error is its class and call frames, never its message", () => {
    const error = new TypeError("GET https://x/y?key=SECRET failed");
    const description = describeError(error) as { thrown: string; frames?: string };
    expect(description.thrown).toBe("TypeError");
    expect(description.frames).toBeDefined();
    for (const line of description.frames!.split("\n")) expect(line.startsWith("at ")).toBe(true);
    expect(json(description)).not.toContain("SECRET");
  });

  it("a class name that isn't plain letters is Error", () => {
    const error = new Error("x");
    error.name = "My Error!";
    expect(describeError(error)).toMatchObject({ thrown: "Error" });
  });

  it("a frame line forged inside the message is never a frame", () => {
    const error = new Error("boom\n    at evil (https://x/a.js:1:1)");
    error.stack = `Error: boom\n    at evil (https://x/a.js:1:1)\n    at real (https://app.example/assets/index.js:10:20)`;
    const description = describeError(error) as { frames?: string };
    expect(description.frames).toBe("at real (https://app.example/assets/index.js:10:20)");
  });

  it("a frame whose URL has a query or fragment is dropped", () => {
    const error = new Error("x");
    error.stack = "Error: x\n    at f (https://x/a.js?token=SECRET:1:1)\n    at g (https://x/b.js#frag:1:1)\n    at h (https://x/c.js:2:3)";
    const description = describeError(error) as { frames?: string };
    expect(description.frames).toBe("at h (https://x/c.js:2:3)");
    expect(FRAME_PATTERN.test("at f (https://x/a.js?token=SECRET:1:1)")).toBe(false);
  });

  it("a stack that doesn't start with the error's own header has no frames", () => {
    const error = new Error("x");
    error.stack = "Something else\n    at h (https://x/c.js:2:3)";
    expect(describeError(error)).toEqual({ thrown: "Error" });
  });

  it("at most 30 frames", () => {
    const error = new Error("x");
    error.stack = ["Error: x", ...Array.from({ length: 40 }, (_, i) => `    at f${i} (https://x/a.js:${i + 1}:1)`)].join("\n");
    const description = describeError(error) as { frames: string };
    expect(description.frames.split("\n")).toHaveLength(30);
  });

  it.each([["a string", "a string"], ["undefined", undefined], ["an object with a message", { message: "x" }], ["null", null]])(
    "%s is a non-error",
    (_label, value) => {
      expect(describeError(value)).toEqual({ thrown: "non-error" });
    },
  );

  it("never throws: an object whose every read throws is a non-error", () => {
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error("read");
        },
        getPrototypeOf() {
          throw new Error("proto");
        },
      },
    );
    expect(describeError(hostile)).toEqual({ thrown: "non-error" });
  });
});

describe("refactor 2 PR 3a final review — the description holds up to errors changed after they were made", () => {
  const TOKEN_FRAME = "    at f (https://h.example/TOKEN-1:1:2)";

  it("a message cleared after the stack was made leaves no frame from the old message", () => {
    const error = new Error(`boom\n${TOKEN_FRAME}`);
    void error.stack; // V8 builds the stack text on first read
    error.message = "";
    expect(json(describeError(error))).not.toContain("TOKEN-1");
  });

  it("an error whose name and message are both empty has no frames", () => {
    const error = Object.assign(new Error(`x\n${TOKEN_FRAME}`), { name: "", message: "" });
    error.stack = `\n${TOKEN_FRAME}\n    at g (https://app.example/assets/index-abc.js:3:4)`;
    expect(describeError(error)).toEqual({ thrown: "Error" });
  });

  it("a name that isn't a string is never the thrown type", () => {
    const error = new Error("m");
    Object.defineProperty(error, "name", { value: { secret: "s", toString: () => "Foo" } });
    expect(describeError(error)).toMatchObject({ thrown: "Error" });
    expect(json(describeError(error))).not.toContain("secret");
  });

  it("a frame must name a script file, so a page or API URL with an id can't ride in one", () => {
    expect(FRAME_PATTERN.test("at f (https://app.example/assets/index-abc.js:1:2)")).toBe(true);
    expect(FRAME_PATTERN.test("at https://app.example/src/features/x.tsx:10:4")).toBe(true);
    expect(FRAME_PATTERN.test("at f (https://app.example/app/workouts/0192a1b2-0000-7000-8000-000000000001:1:2)")).toBe(false);
    expect(FRAME_PATTERN.test("at https://app.example/users/alice@example.com:1:2")).toBe(false);
  });

  it("an empty problem type is about:blank, as the client's own slug reads it", () => {
    const error = new ApiError({ status: 400, type: "", title: "x", requestId: RID });
    expect(describeError(error)).toMatchObject({ slug: "about:blank" });
  });
});

describe("refactor 2 PR 3a, minor 1334 — Safari and Firefox stacks keep their script frames", () => {
  const safari = (stack: string) => Object.assign(new Error("secret Hand Release Pushups"), { stack });

  it("a Safari stack (frames only, fn@url:line:col) keeps each script frame", () => {
    const error = safari(
      "logSet@https://app.example/assets/index-abc.js:12:3456\n@https://app.example/assets/index-abc.js:3:4\nmodule code@https://app.example/assets/main-1f.js:1:2\n[native code]\nforEach@[native code]",
    );
    expect(describeError(error)).toEqual({
      thrown: "Error",
      frames: "logSet@https://app.example/assets/index-abc.js:12:3456\n@https://app.example/assets/index-abc.js:3:4\nmodule code@https://app.example/assets/main-1f.js:1:2",
    });
  });

  it("a Firefox stack (nested names, a trailing line break) keeps each script frame", () => {
    const error = safari("run/<@https://app.example/assets/index-abc.js:5:6\nrun@https://app.example/assets/index-abc.js:7:8\n");
    expect(describeError(error)).toMatchObject({ frames: "run/<@https://app.example/assets/index-abc.js:5:6\nrun@https://app.example/assets/index-abc.js:7:8" });
  });

  it("a frame whose URL has a query, or isn't a script file, is dropped", () => {
    const error = safari("f@https://app.example/assets/index-abc.js?token=TOKEN-2:1:2\ng@https://app.example/app/workouts/0192a1b2-0000-7000-8000-000000000001:3:4\nh@https://app.example/assets/index-abc.js:5:6");
    expect(describeError(error)).toEqual({ thrown: "Error", frames: "h@https://app.example/assets/index-abc.js:5:6" });
    expect(json(describeError(error))).not.toContain("TOKEN-2");
  });

  it("a line that isn't a frame is never kept, and the frames beside it are (an extension's frame, a planted line)", () => {
    expect(describeError(safari("f@https://app.example/assets/index-abc.js:1:2\nHand Release Pushups"))).toEqual({
      thrown: "Error",
      frames: "f@https://app.example/assets/index-abc.js:1:2",
    });
    const withExtension = safari("f@webkit-masked-url://hidden/:1:2\neval code\ng@https://app.example/assets/index-abc.js:3:4");
    expect(describeError(withExtension)).toEqual({ thrown: "Error", frames: "g@https://app.example/assets/index-abc.js:3:4" });
  });

  it("a V8 stack whose message changed after it was made keeps nothing", () => {
    const error = safari("Error: secret\n    at f (https://app.example/assets/index-abc.js:1:2)\n    g@https://app.example/assets/index-abc.js:3:4");
    expect(describeError(error)).toEqual({ thrown: "Error" });
  });

  it("review: a function name with free spaces is never a frame (a hand-written stack can't carry an exercise name)", () => {
    expect(describeError(safari("Hand Release Pushups@https://app.example/assets/index-abc.js:1:2"))).toEqual({ thrown: "Error" });
    expect(SAFARI_FRAME_PATTERN.test("module code@https://app.example/assets/main-1f.js:1:2")).toBe(true);
    expect(SAFARI_FRAME_PATTERN.test("get value@https://app.example/assets/main-1f.js:1:2")).toBe(true);
    expect(SAFARI_FRAME_PATTERN.test("EventListener.handleEvent*f@https://app.example/assets/main-1f.js:1:2")).toBe(true);
  });

  it("review: a V8 frame line a message planted is not kept once its message is shortened", () => {
    const error = new Error("ok\n    at Hand Release Pushups (https://app.example/assets/index-abc.js:1:2)");
    void error.stack;
    error.message = "ok";
    expect(json(describeError(error))).not.toContain("Hand");
    expect(FRAME_PATTERN.test("at async Object.load [as run] (https://app.example/assets/index-abc.js:1:2)")).toBe(true);
    expect(FRAME_PATTERN.test("at new Store (https://app.example/assets/index-abc.js:1:2)")).toBe(true);
  });
});

describe("Spec 13.1 AC19 — the shared hostile inputs leave nothing in a description", () => {
  it.each(HOSTILE_ERRORS.map((h) => [h.name, h] as const))("%s", (_name, hostile) => {
    const text = json(describeError(hostile.make()));
    for (const canary of hostile.canaries) expect(text).not.toContain(canary);
  });
});
