import { installConsoleGuard } from "./helpers/console-guard.js";

// Refactor 2 PR 8c: an unexpected `console.error` fails the test (expect one with `expectConsoleError`). An entry here is
// the exact start of a message no test can avoid, with the reason; never a pattern that could match anything else.
installConsoleGuard({ allow: [] });
