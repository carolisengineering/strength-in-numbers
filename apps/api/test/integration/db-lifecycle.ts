import { afterAll, afterEach, beforeAll } from "vitest";
import {
  shouldRunIntegration,
  startIntegrationDb,
  startPrivateIntegrationDb,
  type AppIntegrationDb,
} from "./helpers.js";

/*
 * Not in `helpers.ts`: that module is also loaded by the integration global setup and the `bench:*` scripts, where
 * importing "vitest" throws.
 */

/**
 * The database a file's `beforeAll` started, read through getters so the file can hold it in a `const` from the start.
 * A getter read before `beforeAll` has attached a database throws, rather than handing back `undefined`.
 * Never spread it (`{ ...db }`): its fields are getters and `stop` is a method, so a spread copies none of them while
 * TypeScript still types the copy as having them (minor 933).
 */
export class IntegrationDbHandle implements AppIntegrationDb {
  #db: AppIntegrationDb | undefined;

  attach(db: AppIntegrationDb): void {
    this.#db = db;
  }

  /** False until `beforeAll` has started the database, and for good in a run without `RUN_INTEGRATION`. */
  get attached(): boolean {
    return this.#db !== undefined;
  }

  #started(): AppIntegrationDb {
    if (this.#db === undefined) throw new Error("integration database used before beforeAll");
    return this.#db;
  }

  get prisma(): AppIntegrationDb["prisma"] {
    return this.#started().prisma;
  }

  get app(): AppIntegrationDb["app"] {
    return this.#started().app;
  }

  get url(): string {
    return this.#started().url;
  }

  get appUrl(): string {
    return this.#started().appUrl;
  }

  get container(): AppIntegrationDb["container"] {
    return this.#started().container;
  }

  /** Stops the started database; nothing to do when none was started. */
  async stop(): Promise<void> {
    await this.#db?.stop();
  }
}

export interface IntegrationDbOptions {
  /** Run on the owner client after each test, once the file's own `afterEach` hooks have run. */
  truncate?: string;
  /** The `beforeAll` timeout; 180 s unless given. */
  timeoutMs?: number;
}

function useDb(start: () => Promise<AppIntegrationDb>, opts: IntegrationDbOptions = {}): IntegrationDbHandle {
  const handle = new IntegrationDbHandle();
  // `describe.skipIf` still runs `beforeAll` (root CLAUDE.md), so the guard is repeated here.
  beforeAll(async () => {
    if (!shouldRunIntegration()) return;
    handle.attach(await start());
  }, opts.timeoutMs ?? 180_000);
  afterAll(async () => {
    await handle.stop();
  });
  const { truncate } = opts;
  if (truncate !== undefined) {
    afterEach(async () => {
      if (handle.attached) await handle.prisma.$executeRawUnsafe(truncate);
    });
  }
  return handle;
}

/**
 * Registers the guarded lifecycle on the shared server (`startIntegrationDb`) and returns the file's database. Call it
 * as the first statement in the `describe`: hooks registered first start first and finish last, so the database
 * outlives the file's own hooks, and the truncate runs after the file's own `afterEach` checks.
 */
export function useIntegrationDb(opts?: IntegrationDbOptions): IntegrationDbHandle {
  return useDb(startIntegrationDb, opts);
}

/** `useIntegrationDb` on a container of the file's own (`startPrivateIntegrationDb`), for a file that needs the whole server. */
export function usePrivateIntegrationDb(opts?: IntegrationDbOptions): IntegrationDbHandle {
  return useDb(startPrivateIntegrationDb, opts);
}
