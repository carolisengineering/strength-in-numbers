/** An error's message, or anything else thrown as a string. */
export const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
