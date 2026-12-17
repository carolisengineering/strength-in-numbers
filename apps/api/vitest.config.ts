import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Unit suite runs with no external deps; integration suite (test/integration)
    // needs a Docker daemon for Testcontainers Postgres. CI runs them as
    // separate jobs via the `test:unit` / `test:integration` scripts; the
    // integration script uses `vitest.integration.config.ts`, whose global setup
    // starts the suite's shared Postgres (issue 361). Under this config an
    // integration file starts a container of its own.
    include: ["test/**/*.test.ts"],
    environment: "node",
    setupFiles: ["./test/setup.ts"],
    hookTimeout: 120_000,
    coverage: {
      provider: "v8",
      reportsDirectory: "./coverage",
      include: ["src/**/*.ts"],
      exclude: ["src/server.ts", "src/main.ts", "src/**/*.d.ts"],
      thresholds: {
        // Spec 01 §2 criterion 19: auth plugin + user repo held >= 90%.
        "src/auth/**/*.ts": { lines: 90, functions: 90 },
        "src/plugins/auth.ts": { lines: 90, functions: 90 },
        "src/repositories/user.ts": { lines: 90, functions: 90 },
        // Spec 05.2 §10: the rate limiter is held to the auth plugin's bar.
        "src/plugins/rate-limit.ts": { lines: 90, functions: 90 },
      },
    },
  },
});
