import type { FastifyBaseLogger } from "fastify";
import { pino, type Level } from "pino";

/**
 * A pino logger that keeps every line it writes: `raw` as written, `lines` the same parsed. The level defaults to
 * `"debug"`. Every test that captures log lines uses this one (minor 927; `capturing-logger.test.ts` scans for an
 * inline copy); a silent logger isn't a capture logger.
 */
export function capturingLogger(opts: { level?: Level } = {}): {
  logger: FastifyBaseLogger;
  lines: Record<string, unknown>[];
  raw: string[];
} {
  const lines: Record<string, unknown>[] = [];
  const raw: string[] = [];
  const logger: FastifyBaseLogger = pino(
    { level: opts.level ?? "debug" },
    {
      write: (s: string) => {
        raw.push(s);
        lines.push(JSON.parse(s));
      },
    },
  );
  return { logger, lines, raw };
}
