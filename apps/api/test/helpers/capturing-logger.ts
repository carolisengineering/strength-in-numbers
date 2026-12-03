import type { FastifyBaseLogger } from "fastify";
import { pino } from "pino";

/** A debug-level pino logger that keeps every line it writes, parsed, in `lines`. */
export function capturingLogger(): { logger: FastifyBaseLogger; lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const logger: FastifyBaseLogger = pino({ level: "debug" }, { write: (s: string) => lines.push(JSON.parse(s)) });
  return { logger, lines };
}
