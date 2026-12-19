import { ApiError, PROBLEM_BASE } from "../api/problem";

/**
 * Spec 13.1 AC19 — errors that carry something a report must never send, each with the canaries to look for. The same
 * list drives `describeError`'s test and the sender's end-to-end test, so both check one set of inputs.
 */
export interface HostileError {
  readonly name: string;
  readonly make: () => unknown;
  readonly canaries: readonly string[];
}

const RID = "0192a1b2-0000-7000-8000-00000000c0de";

export const HOSTILE_ERRORS: readonly HostileError[] = [
  {
    name: "a message with a URL, an id, a token and an email",
    make: () => new TypeError("GET https://api.example/v1/workouts/CANARY-ID-1?access_token=CANARY-TOKEN-1 for lifter@canary.example failed"),
    canaries: ["CANARY-ID-1", "CANARY-TOKEN-1", "lifter@canary.example"],
  },
  {
    name: "a cause with a token and a database URL",
    make: () => new Error("save failed", { cause: new Error("Bearer CANARY-TOKEN-2 postgresql://u:CANARY-DB-2@db.example/sin") }),
    canaries: ["CANARY-TOKEN-2", "CANARY-DB-2", "save failed"],
  },
  {
    name: "a 422 whose field errors carry typed text",
    make: () =>
      new ApiError({
        status: 422,
        type: `${PROBLEM_BASE}validation`,
        title: "Invalid CANARY-TITLE-3",
        requestId: RID,
        errors: [{ path: "/notes", message: "CANARY-TYPED-3 is too long" }],
      }),
    canaries: ["CANARY-TITLE-3", "CANARY-TYPED-3", "/notes"],
  },
  {
    name: "a forged frame line in the message",
    make: () => new Error("boom\n    at f (https://h.example/CANARY-FRAME-4:1:2)"),
    canaries: ["CANARY-FRAME-4", "h.example"],
  },
  {
    name: "a foreign problem type with a token in it",
    make: () => new ApiError({ status: 400, type: "https://evil.example/x?token=CANARY-TOKEN-6", title: "x", requestId: RID }),
    canaries: ["CANARY-TOKEN-6", "evil.example"],
  },
  {
    name: "a network failure whose cause names a URL with a token",
    make: () => ApiError.network(RID, new TypeError("https://api.example/x?token=CANARY-TOKEN-7")),
    canaries: ["CANARY-TOKEN-7"],
  },
  {
    name: "a V8 frame whose URL carries a query",
    make: () => {
      const error = new Error("x");
      error.stack = "Error: x\n    at f (https://app.example/assets/a.js?token=CANARY-TOKEN-8:1:1)\n    at g (https://app.example/assets/b.js:2:3)";
      return error;
    },
    canaries: ["CANARY-TOKEN-8"],
  },
  {
    name: "a Safari stack with an exercise name, a query and a workout URL",
    make: () =>
      Object.assign(new Error("CANARY Hand Release Pushups"), {
        stack: "f@https://app.example/assets/index-abc.js?token=CANARY-TOKEN-9:1:2\ng@https://app.example/app/workouts/0192a1b2-0000-7000-8000-00000000c9c9:3:4\nh@https://app.example/assets/index-abc.js:5:6",
      }),
    canaries: ["CANARY-TOKEN-9", "Hand Release Pushups", "00000000c9c9"],
  },
  {
    name: "a Hevy-key-shaped string in a message",
    make: () => new Error("key 7c4f0e2a-9b1d-4c3e-8a5f-0d6b2e9c1a47 refused"),
    canaries: ["7c4f0e2a-9b1d-4c3e-8a5f-0d6b2e9c1a47"],
  },
];
