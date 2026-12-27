import type { FastifyInstance } from "fastify";
import type { Repositories } from "../repositories/index.js";
import { registerAccountRoutes } from "./account.js";
import { registerAuthcheckRoute } from "./authcheck.js";
import { registerMeRoutes } from "./me.js";
import { registerPersonalRecordRoutes } from "./personal-records.js";
import { registerProgressRoutes } from "./progress.js";
import { registerExerciseRoutes } from "./exercises.js";
import { registerReferenceRoutes } from "./reference.js";
import { registerRoutineRoutes } from "./routines.js";
import { registerSetRoutes } from "./sets.js";
import { registerWorkoutRoutes } from "./workouts.js";
import { registerWorkoutSectionRoutes } from "./workout-sections.js";
import { registerHevyRoutes } from "./hevy.js";
import { registerTelemetryRoutes } from "./telemetry.js";

export interface V1RouteDeps extends Repositories {
  hevyEnabledUserIds: ReadonlySet<string>;
}

export function registerV1Routes(
  app: FastifyInstance,
  deps: V1RouteDeps,
): void {
  registerAuthcheckRoute(app);
  registerMeRoutes(app, { userRepository: deps.userRepository });
  registerAccountRoutes(app, {
    userRepository: deps.userRepository,
    accountExportRepository: deps.accountExportRepository,
  });
  registerExerciseRoutes(app, { exerciseRepository: deps.exerciseRepository });
  registerReferenceRoutes(app, { exerciseRepository: deps.exerciseRepository });
  registerWorkoutRoutes(app, { workoutRepository: deps.workoutRepository });
  registerWorkoutSectionRoutes(app, { workoutRepository: deps.workoutRepository });
  registerRoutineRoutes(app, { routineRepository: deps.routineRepository });
  registerSetRoutes(app, { workoutRepository: deps.workoutRepository });
  registerPersonalRecordRoutes(app, { personalRecordRepository: deps.personalRecordRepository });
  registerProgressRoutes(app, { personalRecordRepository: deps.personalRecordRepository });
  registerTelemetryRoutes(app);
  registerHevyRoutes(app, {
    hevyRepository: deps.hevyRepository,
    hevyImportRepository: deps.hevyImportRepository,
    hevyEnabledUserIds: deps.hevyEnabledUserIds,
  });
}
