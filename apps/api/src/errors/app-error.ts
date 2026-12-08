/**
 * Application error hierarchy (Spec 01 §3, §5).
 *
 * Every AppError carries a machine `slug`, an HTTP `status`, a short `title`,
 * and a `publicDetail` — a fixed, generic, client-safe string. The `message`
 * (Error.message) is the *internal* reason and is for server logs only; it is
 * never placed in a response body. The problem+json mapper lives in ./problem.
 */
import type { Modality } from "@sin/core";

export interface FieldError {
  readonly path: string;
  readonly message: string;
}

interface AppErrorOptions {
  readonly fieldErrors?: readonly FieldError[];
  readonly cause?: unknown;
}

/** What a problem response says about an error class: fixed per class, so the OpenAPI document reads it without an instance. */
export interface ProblemStatic {
  readonly status: number;
  readonly slug: string;
  readonly title: string;
}

export abstract class AppError extends Error {
  /** Each subclass states its problem once, statically; the constructor copies it onto the instance. */
  declare static readonly problem: ProblemStatic;

  // Own fields of every instance (the serializer and tests read them off instances; a prototype getter would vanish from
  // a spread or `JSON.stringify`). `declare`d, so they are assigned in the constructor, after `name` and `fieldErrors`,
  // keeping the own-key order a logged error has always had.
  declare readonly status: number;
  declare readonly slug: string;
  declare readonly title: string;
  /** Generic, client-facing detail. Never derived from internal state. */
  abstract readonly publicDetail: string;

  readonly fieldErrors: readonly FieldError[] | undefined;

  constructor(internalMessage: string, options?: AppErrorOptions) {
    super(internalMessage, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.fieldErrors = options?.fieldErrors;
    // A class that forgot its own `problem` would otherwise inherit the base's empty declaration and fail obscurely on
    // its first throw (the compiler can't require a static): say which class, at once.
    if (!Object.hasOwn(new.target, "problem")) throw new TypeError(`${new.target.name} has no static \`problem\` of its own`);
    const { status, slug, title } = (new.target as unknown as { problem: ProblemStatic }).problem;
    this.status = status;
    this.slug = slug;
    this.title = title;
  }
}

export class UnauthenticatedError extends AppError {
  static override readonly problem = { status: 401, slug: "unauthenticated", title: "Unauthenticated" } as const;
  readonly publicDetail = "Authentication is required to access this resource.";

  constructor(internal = "missing or malformed Authorization header") {
    super(internal);
  }
}

export class InvalidTokenError extends AppError {
  static override readonly problem = { status: 401, slug: "invalid-token", title: "Invalid token" } as const;
  readonly publicDetail =
    "The access token failed validation or is missing required claims.";

  constructor(internal: string) {
    super(internal);
  }
}

export class AuthUnavailableError extends AppError {
  static override readonly problem = { status: 503, slug: "auth-unavailable", title: "Authentication temporarily unavailable" } as const;
  readonly publicDetail =
    "Unable to validate credentials right now. Please retry shortly.";

  constructor(internal: string, options?: { cause?: unknown }) {
    super(internal, options);
  }
}

/** `/readyz` when the readiness check fails (Spec 01 §5). */
export class NotReadyError extends AppError {
  static override readonly problem = { status: 503, slug: "not-ready", title: "Not ready" } as const;
  readonly publicDetail = "The service is not ready to accept requests.";
}

export class AccountDeletedError extends AppError {
  static override readonly problem = { status: 403, slug: "account-deleted", title: "Account deleted" } as const;
  readonly publicDetail = "This account has been deleted.";

  constructor(internal = "user row has deleted_at set") {
    super(internal);
  }
}

export class ValidationError extends AppError {
  static override readonly problem = { status: 422, slug: "validation-error", title: "Validation error" } as const;
  readonly publicDetail = "The request body failed validation.";

  constructor(
    fieldErrors: readonly FieldError[],
    internal = "request body validation failed",
  ) {
    super(internal, { fieldErrors });
  }
}

export class PayloadTooLargeError extends AppError {
  static override readonly problem = { status: 413, slug: "payload-too-large", title: "Payload too large" } as const;
  readonly publicDetail = "The request body exceeds the maximum allowed size.";

  constructor(internal = "request body over the configured byte limit") {
    super(internal);
  }
}

export class UnsupportedMediaTypeError extends AppError {
  static override readonly problem = { status: 415, slug: "unsupported-media-type", title: "Unsupported media type" } as const;
  readonly publicDetail = "The request's Content-Type is not supported.";

  constructor(internal = "unsupported or missing Content-Type") {
    super(internal);
  }
}

export class BadRequestError extends AppError {
  static override readonly problem = { status: 400, slug: "bad-request", title: "Bad request" } as const;
  readonly publicDetail = "The request could not be understood.";

  constructor(internal = "malformed request") {
    super(internal);
  }
}

export class NotFoundError extends AppError {
  static override readonly problem = { status: 404, slug: "not-found", title: "Not found" } as const;
  readonly publicDetail = "The requested resource was not found.";

  constructor(internal = "resource not found") {
    super(internal);
  }
}

export class InternalError extends AppError {
  static override readonly problem = { status: 500, slug: "internal", title: "Internal server error" } as const;
  readonly publicDetail = "An unexpected error occurred.";

  constructor(internal = "unhandled error", options?: { cause?: unknown }) {
    super(internal, options);
  }
}

export class CustomExerciseLimitError extends AppError {
  static override readonly problem = { status: 409, slug: "exercise-limit-reached", title: "Custom exercise limit reached" } as const;
  readonly publicDetail =
    "You have reached the maximum number of custom exercises.";

  constructor(internal = "per-user active custom exercise cap exceeded") {
    super(internal);
  }
}

/**
 * Spec 03.4 AC4: the type of an exercise whose lineage has logged sets can change only to one that logs the same
 * measures. The two modalities ride along for the route's log line only — never in the detail or the message (#57).
 */
export class ExerciseTypeLockedError extends AppError {
  static override readonly problem = { status: 409, slug: "exercise-type-locked", title: "Exercise type locked" } as const;
  readonly publicDetail =
    "This exercise already has logged sets, so its type can only change to one that logs the same measures. Create a new exercise instead.";

  readonly fromModality: Modality;
  readonly toModality: Modality;

  constructor(fromModality: Modality, toModality: Modality) {
    super("type change refused: the exercise lineage has logged sets and the types log different measures");
    this.fromModality = fromModality;
    this.toModality = toModality;
  }
}

export class ExerciseRetiredError extends AppError {
  static override readonly problem = { status: 409, slug: "exercise-retired", title: "Exercise retired" } as const;
  readonly publicDetail =
    "This exercise has been retired and can no longer be modified.";

  /** Spec 09: a routine write / start names the offending item through `fieldErrors`. */
  constructor(
    internal = "target exercise is_active=false",
    options?: { fieldErrors?: readonly FieldError[] },
  ) {
    super(internal, options);
  }
}

export class ExerciseImmutableError extends AppError {
  static override readonly problem = { status: 403, slug: "exercise-immutable", title: "Exercise immutable" } as const;
  readonly publicDetail = "This is a global exercise and cannot be deleted.";

  constructor(internal = "target exercise is a global row") {
    super(internal);
  }
}

export class ExerciseImmutableUseForkError extends AppError {
  static override readonly problem = { status: 409, slug: "exercise-immutable-use-fork", title: "Exercise immutable — use fork" } as const;
  readonly publicDetail =
    "This is a global exercise and cannot be edited directly. Fork it first.";

  constructor(internal = "target exercise is a global row; PATCH refused") {
    super(internal);
  }
}

export class ExerciseAlreadyOwnedError extends AppError {
  static override readonly problem = { status: 409, slug: "exercise-already-owned", title: "Exercise already owned" } as const;
  readonly publicDetail =
    "You already own this exercise. Edit it directly instead of forking.";

  constructor(internal = "fork target is already owned by the caller") {
    super(internal);
  }
}

/**
 * Spec 03.3 §5 — `GET /v1/exercises?since=` carried a token ahead of the server's
 * current snapshot (crafted, or held across a database restore / cluster move).
 * The client must discard its cached catalog and do a full pull. Never clamped:
 * clamping would silently skip every write made after a restore.
 */
export class SyncTokenExpiredError extends AppError {
  static override readonly problem = { status: 410, slug: "sync-token-expired", title: "Sync token expired" } as const;
  readonly publicDetail =
    "This sync token is no longer valid. Discard your cached catalog and pull it fresh.";

  constructor(internal = "since token is ahead of the server's current snapshot") {
    super(internal);
  }
}

/** Spec 05.0 §5/§6.5, narrowed by Spec 07.4 (D17): a finish (`PATCH /v1/workouts/{id}` with a
 * non-null `endedAt`) against a workout that is already finished. The client's Finish recovery
 * path reads it as "my first finish landed"; child writes no longer raise it. */
export class WorkoutFinishedError extends AppError {
  static override readonly problem = { status: 409, slug: "workout-finished", title: "Workout finished" } as const;
  readonly publicDetail = "This workout has already been finished.";

  constructor(internal = "target workout has ended_at set") {
    super(internal);
  }
}

/** Spec 07.4 §5.2 / AC10 — a finished-workout delete would leave the workout with no sets. No
 * extension member; `workoutId` is internal (for the `workout_edit_refused` log line only). */
export class WorkoutWouldBeEmptyError extends AppError {
  static override readonly problem = { status: 409, slug: "workout-would-be-empty", title: "Workout would have no sets" } as const;
  readonly publicDetail = "This would leave the workout with no sets. Delete the whole workout instead.";

  constructor(readonly workoutId: string) {
    super("finished workout would have no sets");
  }
}

/** Spec 05.0 §5/§6.2 — the caller already has a row with ended_at IS NULL.
 * The body carries no workout id (no problem+json extension member); the
 * client recovers via GET /v1/workouts/active. */
export class WorkoutInProgressExistsError extends AppError {
  static override readonly problem = { status: 409, slug: "workout-in-progress-exists", title: "Workout already in progress" } as const;
  readonly publicDetail =
    "You already have a workout in progress. Resume or discard it first.";

  constructor(internal = "workout_user_active_key: caller already has ended_at IS NULL") {
    super(internal);
  }
}

/** Spec 05.1 §5/§6.5 — a finish (PATCH /v1/workouts/{id} with endedAt) found a
 * `working` set missing a measure its modality requires. No extension member:
 * the body carries no set or exercise id (the same no-id-leak convention as
 * WorkoutInProgressExistsError). */
export class IncompleteWorkingSetsError extends AppError {
  static override readonly problem = { status: 409, slug: "incomplete-working-sets", title: "Working sets incomplete" } as const;
  readonly publicDetail =
    "One or more working sets are missing required data and must be completed or removed before finishing this workout.";

  constructor(internal = "a working set is missing a required measure") {
    super(internal);
  }
}

/** Spec 09 §5 — the caller already has a routine with this name (case-insensitive,
 * `routine_user_name_key`). Decided by the unique index, never a read-then-write. */
export class RoutineNameTakenError extends AppError {
  static override readonly problem = { status: 409, slug: "routine-name-taken", title: "Routine name taken" } as const;
  readonly publicDetail = "A routine with this name already exists.";

  constructor(internal = "routine_user_name_key: caller already has a routine with this name") {
    super(internal);
  }
}

/** Spec 09 §5 / D6 — the caller has ROUTINES_PER_USER_MAX routines. */
export class RoutineLimitError extends AppError {
  static override readonly problem = { status: 409, slug: "routine-limit", title: "Routine limit reached" } as const;
  readonly publicDetail = "You have reached the maximum number of routines.";

  constructor(internal = "per-user routine cap exceeded") {
    super(internal);
  }
}

/** Spec 09.4 AC5 — the workout already has ROUTINE_SECTIONS_MAX sections. */
export class WorkoutSectionLimitError extends AppError {
  static override readonly problem = { status: 409, slug: "workout-section-limit", title: "Workout section limit reached" } as const;
  readonly publicDetail = "A workout can have at most 8 sections.";

  constructor(internal = "per-workout section cap exceeded") {
    super(internal);
  }
}

/** Spec 09.5 AC14 / AC16 — the section has no timer that takes this write (untimed, or a Set Timer's result). */
export class SectionTimerMismatchError extends AppError {
  static override readonly problem = { status: 409, slug: "section-timer-mismatch", title: "Section timer mismatch" } as const;
  readonly publicDetail = "This section's timer doesn't take that.";

  constructor(internal = "section timer does not take this write") {
    super(internal);
  }
}

/** Spec 09.5 AC13 — a timer change would clear recorded round times or a result, and `discardResult` was not sent. */
export class SectionResultExistsError extends AppError {
  static override readonly problem = { status: 409, slug: "section-result-exists", title: "Section result exists" } as const;
  readonly publicDetail = "Changing the timer would clear the recorded times and result. Send discardResult to confirm.";

  constructor(internal = "timer change over recorded data without discardResult") {
    super(internal);
  }
}

export type RateLimitLayer = "ip" | "ip-docs" | "user-rate" | "user-inflight" | "user-export";

/** Spec 05.2 §5 — which limit fired. Internal only: logged, never rendered. */
export interface RateLimitSource {
  readonly layer: RateLimitLayer;
  readonly group?: string;
}

/** Spec 05.2 §5 — one of the three limit layers rejected the request. The
 * error contract sets `Retry-After` from `retryAfterSeconds`. */
export class RateLimitedError extends AppError {
  static override readonly problem = { status: 429, slug: "rate-limited", title: "Too many requests" } as const;
  readonly publicDetail: string;
  readonly retryAfterSeconds: number;
  readonly source: RateLimitSource;

  constructor(retryAfterSeconds = 1, source: RateLimitSource = { layer: "ip" }) {
    // A store with no usable ttl must still produce a whole number ≥ 1 (AC9).
    const seconds = Number.isFinite(retryAfterSeconds) ? Math.max(1, Math.ceil(retryAfterSeconds)) : 1;
    super(`rate limited (${source.layer}${source.group ? `:${source.group}` : ""})`);
    this.retryAfterSeconds = seconds;
    this.source = source;
    this.publicDetail = `Too many requests — retry after ${seconds} seconds.`;
  }
}

// Spec 19.0 §5.5: the Hevy link problems (owner-only, unpublished routes).

export class HevySendInProgressError extends AppError {
  static override readonly problem = { status: 409, slug: "hevy-send-in-progress", title: "Send in progress" } as const;
  readonly publicDetail = "This workout is already being sent to Hevy. Try again in a moment.";

  constructor(internal = "a fresh hevy_link claim exists") {
    super(internal);
  }
}

export class HevyWorkoutNotFinishedError extends AppError {
  static override readonly problem = { status: 409, slug: "hevy-workout-not-finished", title: "Workout not finished" } as const;
  readonly publicDetail = "Only a finished workout can be sent to Hevy.";

  constructor(internal = "workout.ended_at IS NULL") {
    super(internal);
  }
}

export class HevyNoClaimError extends AppError {
  static override readonly problem = { status: 409, slug: "hevy-no-claim", title: "No send in progress" } as const;
  readonly publicDetail = "There is no send in progress for this workout.";

  constructor(internal = "no hevy_link claim to complete") {
    super(internal);
  }
}

export class HevyLinkConflictError extends AppError {
  static override readonly problem = { status: 409, slug: "hevy-link-conflict", title: "Already linked" } as const;
  readonly publicDetail = "This workout is already linked to a different Hevy workout.";

  constructor(internal = "hevy_link holds another hevy_workout_id") {
    super(internal);
  }
}

export class HevyIdInUseError extends AppError {
  static override readonly problem = { status: 409, slug: "hevy-id-in-use", title: "Hevy workout already linked" } as const;
  readonly publicDetail = "That Hevy workout is already linked to another workout.";

  constructor(internal = "(user_id, hevy_workout_id) already linked") {
    super(internal);
  }
}
