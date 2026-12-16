/**
 * Refactor 2 PR 7: the web scripts' check-and-fail lines. `check` writes `<prefix>: ok — <message>` to stdout, or
 * `<prefix>: FAIL — <message>` to stderr and marks the run failed; the script reads `failed` at exit for its code.
 * `check` closes over its checker, so a script can call it unbound (each names it `assert`).
 */
export function makeChecker(prefix) {
  let failed = false;
  return {
    check(cond, msg) {
      if (cond) {
        process.stdout.write(`${prefix}: ok — ${msg}\n`);
      } else {
        process.stderr.write(`${prefix}: FAIL — ${msg}\n`);
        failed = true;
      }
    },
    get failed() {
      return failed;
    },
  };
}
