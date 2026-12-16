// Types for checker.mjs (imported by the API's unit tests).
export function makeChecker(prefix: string): { check(cond: unknown, msg: string): void; readonly failed: boolean };
