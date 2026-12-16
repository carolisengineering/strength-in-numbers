import { pino } from "pino";

/** A logger that writes nothing, for code under test that takes one (refactor 2 PR 8a). Nothing mutates it. */
export const SILENT_LOG = pino({ level: "silent" });
