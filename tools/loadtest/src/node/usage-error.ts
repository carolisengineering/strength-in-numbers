/**
 * Refactor 2 PR 4a §2.4 (owner, 2026-12-13) — a mistyped command or missing setup (`.env.loadtest`, a variable in it,
 * production not set up). It exits 2, like the tool's other refusals, so 2 always means "nothing ran: fix the command
 * or the setup", and 1 always means "it ran and failed or didn't finish".
 */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export function exitCodeFor(err: unknown): 1 | 2 {
  return err instanceof UsageError ? 2 : 1;
}
