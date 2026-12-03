import type { FastifyBaseLogger, FastifyInstance, RouteOptions } from "fastify";
import { buildApp, type BuildAppDeps } from "../../src/app.js";
import { loadConfig, type Config } from "../../src/config.js";
import type { TokenVerifier } from "../../src/auth/verify.js";
import type { ExerciseRepository } from "../../src/repositories/exercise.js";
import type { WorkoutRepository } from "../../src/repositories/workout.js";
import type { PersonalRecordRepository } from "../../src/repositories/personal-record.js";
import type { RoutineRepository } from "../../src/repositories/routine.js";
import type { AccountExportRepository } from "../../src/repositories/account-export.js";
import type { HevyRepository } from "../../src/repositories/hevy.js";
import type { HevyImportRepository } from "../../src/repositories/hevy-import.js";
import { RATE_LIMITS, type RateLimitConfig, type WriteGroup } from "../../src/plugins/rate-limit.js";
import {
  FakeExerciseRepository,
  FakePersonalRecordRepository,
  FakeAccountExportRepository,
  FakeHevyImportRepository,
  FakeHevyRepository,
  FakeRoutineRepository,
  FakeUserRepository,
  FakeWorkoutRepository,
  authContext,
  fakeVerifier,
} from "./fakes.js";

export const TEST_ENV: Record<string, string> = {
  NODE_ENV: "test",
  PORT: "3000",
  DATABASE_URL: "postgresql://u:p@localhost:5432/sin",
  AUTH0_ISSUER: "https://si-staging.us.auth0.com/",
  AUTH0_AUDIENCE: "https://api.strengthinnumbers.app",
  AUTH0_CLAIM_NAMESPACE: "https://strengthinnumbers.app/",
  WEB_ORIGIN: "http://localhost:5173,https://app.example.com",
};

export const testConfig = (): Config => loadConfig({ ...TEST_ENV });

/**
 * A bearer header for tests whose verifier is a `fakeVerifier`, and the same with a JSON body. Importing this module loads the app,
 * so the telemetry tests, which load it only after telemetry starts, keep their own copy.
 */
export const BEARER: Readonly<{ authorization: string }> = { authorization: "Bearer test-token" };
export const BEARER_JSON: Readonly<{ authorization: string; "content-type": string }> = {
  ...BEARER,
  "content-type": "application/json",
};

export interface TestAppOptions<
  R extends ExerciseRepository = FakeExerciseRepository,
  W extends WorkoutRepository = FakeWorkoutRepository,
> {
  config?: Config;
  tokenVerifier?: TokenVerifier;
  userRepository?: FakeUserRepository;
  /** Defaults to a fake; integration tests pass the real repository. */
  exerciseRepository?: R;
  /** Defaults to a fake; integration tests pass the real repository. */
  workoutRepository?: W;
  /** Spec 07.0 — defaults to an in-memory fake. */
  personalRecordRepository?: PersonalRecordRepository;
  /** Spec 09 — defaults to an in-memory fake over `exerciseRepository`. */
  routineRepository?: RoutineRepository;
  /** Spec 11 — defaults to a fake over the fake user repository. */
  accountExportRepository?: AccountExportRepository;
  /** Spec 19.0 — defaults to an in-memory fake over the fake workout repository. */
  hevyRepository?: HevyRepository;
  /** Spec 19.1 — defaults to an in-memory fake. */
  hevyImportRepository?: HevyImportRepository;
  logger?: FastifyBaseLogger | boolean;
  checkReadiness?: () => Promise<void>;
  readinessTtlMs?: number;
  /** Spec 05.2 — defaults to the production `RATE_LIMITS`. */
  rateLimits?: RateLimitConfig;
  /** Spec 21.0 — passed through to `buildApp` (the cross-user route registry). */
  onRoute?: (route: RouteOptions) => void;
}

/** Spec 05.2 — for tests that legitimately send more requests than production allows. */
export const GENEROUS_LIMITS: RateLimitConfig = {
  windowMs: 60_000,
  ip: 1_000_000,
  docs: 1_000_000,
  exportPerUser: 1_000_000,
  groups: { sets: 1_000_000, workouts: 1_000_000, exercises: 1_000_000, routines: 1_000_000, me: 1_000_000, hevy: 1_000_000 },
  inflight: 1_000_000,
};

/** Spec 05.2 — `GENEROUS_LIMITS` with the given limits tightened. */
export function limitsWith(
  over: Partial<Omit<RateLimitConfig, "groups">> & { groups?: Partial<Record<WriteGroup, number>> },
): RateLimitConfig {
  return { ...GENEROUS_LIMITS, ...over, groups: { ...GENEROUS_LIMITS.groups, ...over.groups } };
}

export { RATE_LIMITS };

export async function buildTestApp<
  R extends ExerciseRepository = FakeExerciseRepository,
  W extends WorkoutRepository = FakeWorkoutRepository,
>(
  opts: TestAppOptions<R, W> = {},
): Promise<{
  app: FastifyInstance;
  repo: FakeUserRepository;
  exerciseRepo: R;
  workoutRepo: W;
  routineRepo: RoutineRepository;
}> {
  const repo = opts.userRepository ?? new FakeUserRepository();
  const exerciseRepo = (opts.exerciseRepository ??
    new FakeExerciseRepository()) as R;
  const routineRepo = opts.routineRepository ?? new FakeRoutineRepository(exerciseRepo);
  const workoutRepo = (opts.workoutRepository ??
    new FakeWorkoutRepository(exerciseRepo, routineRepo instanceof FakeRoutineRepository ? routineRepo : undefined)) as W;
  const deps: BuildAppDeps = {
    config: opts.config ?? testConfig(),
    logger: opts.logger ?? false,
    checkReadiness: opts.checkReadiness ?? (async () => {}),
    readinessTtlMs: opts.readinessTtlMs,
    tokenVerifier: opts.tokenVerifier ?? fakeVerifier(() => authContext()),
    userRepository: repo,
    exerciseRepository: exerciseRepo,
    workoutRepository: workoutRepo,
    personalRecordRepository: opts.personalRecordRepository ?? new FakePersonalRecordRepository(),
    routineRepository: routineRepo,
    accountExportRepository: opts.accountExportRepository ?? new FakeAccountExportRepository(repo),
    hevyRepository: opts.hevyRepository ?? new FakeHevyRepository(),
    hevyImportRepository: opts.hevyImportRepository ?? new FakeHevyImportRepository(),
    rateLimits: opts.rateLimits,
    ...(opts.onRoute ? { onRoute: opts.onRoute } : {}),
  };
  const app = await buildApp(deps);
  return { app, repo, exerciseRepo, workoutRepo, routineRepo };
}
