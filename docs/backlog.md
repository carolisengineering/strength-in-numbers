# Backlog — deferred non-security fixes / known issues

Deferred, non-security work: known issues, rough edges, and follow-ups that were
consciously not fixed when they were found. Security items live in
`docs/security-backlog.md` (SB-*) instead.

Each entry records what is wrong, why it was deferred, and what "done" looks
like, so a future session can pick it up without re-deriving the analysis.
Numbering is append-only — never renumber an existing BL.

| ID | Area | Summary | Severity | Found |
|----|------|---------|----------|-------|
| [BL-1](#bl-1) | Catalog sync | **Resolved (Spec 03.3)** — a newly created/forked row could be permanently skipped by an `updated_since` delta | Medium | 2026-09-17 |
| [BL-2](#bl-2) | Catalog writes | **Resolved (2026-10-22, #24)** — `updateExercise`'s zero-row fallback reports a misleading 409 on an invariant break | Minor | 2026-09-17 |
| [BL-3](#bl-3) | Catalog writes | **Resolved (2026-10-23, #25)** — `PATCH` on a retired global row says "use fork", but fork then rejects it as retired | Minor | 2026-09-17 |
| [BL-4](#bl-4) | Testing | **Resolved (2026-10-22, #26)** — Route-level (`inject`) coverage thinner than repository-level for several 03.2 error cases | Minor | 2026-09-17 |
| [BL-5](#bl-5) | Observability | **Resolved (2026-10-22, #27)** — Routine 4xx on catalog writes log at `error` severity | Minor | 2026-09-17 |
| [BL-6](#bl-6) | API contract | **Resolved (2026-09-28, #28)** — `openapi.json` documented only success responses, not the 4xx matrix D19 designed | Minor | 2026-09-17 |
| [BL-7](#bl-7) | API contract | **Resolved (2026-09-24)** — `@fastify/swagger` forced `requestBody.required: true`, misdescribing the optional `/fork` overlay | Minor | 2026-09-17 |
| [BL-9](#bl-9) | Catalog sync | Restore-epoch hardening for sync tokens must land (or every `1.` token be force-410'd) before the Spec 15 Neon → AWS cutover | Medium (deadline) | 2026-09-19 |
| [BL-8](#bl-8) | Infra / catalog sync | No `idle_in_transaction_session_timeout` on the app DB role, so a leaked idle-in-transaction session can pin the sync-token horizon | Minor | 2026-09-19 |
| [BL-10](#bl-10) | Error contract | A malformed percent-encoded URL gets Fastify's plain-JSON 400, not problem+json | Minor | 2026-09-28 |
| [BL-11](#bl-11) | API contract | `POST /v1/workouts` echoes an upper-case `clientGeneratedId` lower-cased | Minor | 2026-10-01 |
| [BL-12](#bl-12) | Testing / catalog | **Resolved (Spec 06.4)** — the catalog store had no test where a refresh overlaps `createCustom` or `recordPick` | Minor | 2026-10-02 |

---

## BL-1

**A newly created or forked exercise can be permanently skipped by a delta pull.**

**Status: Resolved (2026-09-19)** by [Spec 03.3](specs/03.3-catalog-sync-token.md):
the timestamp cursor was replaced by a commit-ordered sync token (a
trigger-stamped `exercise.change_xid` plus a `syncToken` taken from
`pg_snapshot_xmin(pg_current_snapshot())` in the same statement as the rows),
which cannot skip a row by construction; the #23 interleaving below is now a
permanent regression test (Spec 03.3 AC5). Implementation PR: link pending. The
analysis below is kept as history — it describes the pre-03.3
`updated_since` / `serverTime` design, which no longer exists.

`insertWithCap` (`apps/api/src/repositories/exercise.prisma.ts`) stamps
`created_at`/`updated_at` with `now()`, which in Postgres is
`transaction_timestamp()` — fixed at `BEGIN`, therefore *before* the
`pg_advisory_xact_lock` wait and before commit. Meanwhile `findCatalogDelta`
advances the client's `serverTime` cursor to `MAX(updated_at)` over the rows the
caller can already see.

Concrete same-caller sequence:

1. Tab A fires `POST /v1/exercises`. Its transaction begins at T=0, so the new
   row is stamped `updated_at = 0`, then blocks on the advisory lock behind
   another in-flight create.
2. Tab B fires `PATCH /v1/exercises/{other}` at T=60; it takes no advisory lock,
   so it commits freely at T=70 with `updated_at = 60`.
3. A delta pull at T=120 sees the PATCH and returns cursor `60`.
4. Tab A's insert finally commits at T=150, still carrying `updated_at = 0`.
5. The next delta (`WHERE updated_at > 60`) never returns it. The client
   silently misses its own new exercise until a full re-pull.

Spec 03.2 §6 / D17 argues this is safe because "a row's app-stamped `updated_at`
can never be seen by a reader before the writing transaction commits". That is
true but insufficient: the cursor can advance past a still-uncommitted row's
timestamp via a *different*, already-visible row. Because `PATCH` and `DELETE`
take no advisory lock, they can commit inside a create's lock-wait window, which
makes the window materially wider than plain network latency.

**Why deferred:** found by code review after Spec 03.2 was otherwise complete and
verified. Switching `now()` to `clock_timestamp()` narrows the window but does
not close it, so this is a design fix to how the cursor is derived, not a
one-line patch — it belongs with the sync work rather than bolted onto 03.2.

**Done looks like:** the emitted `serverTime` cursor is clamped behind the oldest
in-flight write (or derived from commit order rather than statement/transaction
time), with a test that fails against the current implementation — i.e. one that
holds a create's transaction open past a concurrent commit and proves the created
row still arrives in a subsequent delta. Update DESIGN.md §6 and Spec 03.1's
cursor description alongside the fix, and revisit D17's reasoning, which is
currently stated too strongly.

## BL-2

**Status: Resolved (2026-10-22, GitHub #24).** When the gated `UPDATE` matches no row and the
re-read row is still owned and active, `updateExercise` now throws `InternalError` (500). A
row retired in between is still `409 exercise-retired`. The text below is the original report.

**`updateExercise`'s zero-row fallback reports a misleading 409.**

In `updateExercise` (`apps/api/src/repositories/exercise.prisma.ts`), when the
gated `UPDATE` affects zero rows, the code re-reads the row and — if it is still
active — throws `ExerciseImmutableUseForkError` (409, "this is a global row, use
fork"). Ownership cannot change under a caller, so this branch is unreachable in
practice. If it ever does fire, it means a genuine invariant break, and a 409
telling the client to fork papers over it.

**Done looks like:** that branch throws `InternalError` instead, so a real
invariant break surfaces as one rather than as routine client-facing advice.

## BL-3

**`PATCH` on a retired global row sends the client to an endpoint that will refuse it.**

`PATCH /v1/exercises/{id}` on a global row returns 409
`exercise-immutable-use-fork` unconditionally, including when that global row is
retired (`is_active = false`). Following that advice, `POST
/v1/exercises/{id}/fork` then returns 409 `exercise-retired`. Spec 03.2 §6
specifies the unconditional "global → use fork" mapping, so the current behavior
is conformant — it is just a small dead end for the client.

**Done looks like:** either `PATCH` checks retired-ness before global-ness for
this case and returns `exercise-retired` directly, or the spec explicitly notes
the two-step outcome as intended. Needs a spec decision first, since it changes
documented behavior.

**Resolved 2026-10-23 (#25):** the owner chose the first option. `PATCH` checks
retired before global and answers `409 exercise-retired`; Spec 03.2 AC5, §5, §6
and §12 are amended.

## BL-4

**Status: Resolved (2026-10-22, GitHub #26).** `apps/api/test/unit/routes-exercises-writes.test.ts`
has an `inject` test for each case below, and the fake exercise repository now hides other
users' rows the way the real query does. The text below is the original report.

**Route-level test coverage is thinner than repository-level for several 03.2 cases.**

Spec 03.2 §10 describes these acceptance criteria in terms of `fastify.inject`,
but several are currently proven only at the repository layer: `PATCH` → 409
`exercise-retired` (AC5), `PATCH` merged-invalid → 422 (AC4), fork-on-retired →
409 (AC7), fork overlay merged-invalid → 422 (AC6), and `PATCH`/fork/`DELETE` on
another user's row → 404 (AC8, which asks specifically for indistinguishability
at the API boundary). Invalid-token 401 is asserted only for `POST /v1/exercises`
though AC11 covers all four routes.

The behavior is genuinely verified — the gap is that a wiring mistake in the
route layer (wrong error surfaced, wrong status mapped) would not be caught.

**Done looks like:** one `inject` test per case above, in
`apps/api/test/unit/routes-exercises-writes.test.ts`.

## BL-5

**Status: Resolved (2026-10-22, GitHub #27)** in `apps/api/src/errors/contract.ts`:
any error whose problem status is below 500 logs at `info` as `request rejected`
(with `slug` and `status`), on every route, not only the catalog writes; `error`
(`request error`) is kept for 5xx. One exception: `401 invalid-token` (a token that
fails verification) logs the same line at `warn`, so a broken Auth0 setup still
stands out; a missing token is ordinary traffic and stays at `info`. The two dedicated `warn` lines (sync token
expired, rate limited) are unchanged. Spec 03.2 §9's rejection counters were not
added: a new metric goes through the Spec 13.0 telemetry allowlist, so it is its
own change, tracked as [BL-26](#bl-26). The text below is the original report.

**Routine 4xx on the catalog write endpoints log at `error` severity.**

`exercise-limit-reached`, `exercise-retired`, `exercise-immutable-use-fork` and
friends have no dedicated log line, so they fall to the generic
`request.log.error({ err }, "request error")` handler. Every ordinary
404/409/422 on these endpoints is therefore an `error`-level log entry.

This is pre-existing Spec 01 behavior rather than something 03.2 introduced, but
the write endpoints will produce enough routine rejections to make it noticeable
on Render, and it distorts error-rate alerting.

**Done looks like:** expected `AppError` subclasses (4xx) log at `info`/`warn`,
with `error` reserved for 5xx and genuinely unexpected throws. Spec 03.2 §9's
rejection counters can hang off the same change.

## BL-6

**Status: Resolved (2026-09-28, GitHub #28)** by
`apps/api/src/openapi/problem-responses.ts`, wired into the `fastifySwagger`
registration in `apps/api/src/app.ts` beside BL-7's transform. Every documented
`/v1` operation (not just the catalog writes) now lists each problem+json status
it can return, `$ref`ing a shared `components.schemas.Problem`, with `type`
narrowed to the exact problem URLs that status carries on that operation. Routes
declare their domain errors in `config.problems`; auth, 500 and request-shape
errors are added centrally; a documented `/v1` route with no declaration fails
boot. `openapi-problem-matrix.test.ts` pins the full operation × status matrix.
The one status still not documented is the malformed-URL 400 — see BL-10. The
analysis below is kept as history.

**`openapi.json` documents only success responses for the catalog write operations.**

The four new operations declare `201`/`200`/`204` only. The 403/409/422 matrix
that decision D19 went to real trouble to design is invisible in the published
contract. This matches the existing `/v1/me` convention and Spec 03.2 AC11 only
requires the paths to appear, so it is not a regression — but the contract
under-describes the API for any client generated from it.

**Done looks like:** a shared problem+json response component referenced by the
4xx responses each operation can actually return, applied consistently across
`/v1/me` and the catalog routes rather than only the new ones.

## BL-7

**Status: Resolved (2026-09-24)** by a `transformObject` hook
(`apps/api/src/openapi/optional-body.ts`, `markNullableBodiesOptional`) wired
into the existing `fastifySwagger` registration in `apps/api/src/app.ts`: it
walks the emitted document and flips `requestBody.required` to `false`
wherever the body schema admits `null` (`type: "null"`, a `type` array
containing it, `nullable: true`, or recursively via `anyOf`/`oneOf`). Because
the hook runs inside `app.swagger()` itself, both the served `GET
/openapi.json` and `apps/api/scripts/emit-openapi.ts`'s output pick it up
identically, so the CI drift check (`openapi-catalog.test.ts`) still passes
deterministically. `openapi.json`'s fork operation now reads `required:
false`. The repo pins 9.8.1; the latest upstream release, 9.9.0
(2026-09-22), still hardcodes `required: true`, so a version bump is not a
fix path. The analysis below is kept as history.

**The published contract says the `/fork` overlay body is required, when it isn't.**

`POST /v1/exercises/{id}/fork` accepts a request with no body at all (the overlay
is optional per Spec 03.2 §5, and this is verified by a route test). The route
schema documents that correctly — `anyOf: [<object>, null]` with `default: {}`.

But `@fastify/swagger` (9.8.1) hardcodes `requestBody.required: true` in the
emitted document whenever `schema.body` is defined at all, regardless of the
schema's own nullability; the library's source comments confirm this is
deliberate on their side. So `openapi.json` misdescribes the endpoint: a client
generated from the contract will believe a body is mandatory when the server
happily accepts none.

Runtime behavior is correct — this is a documentation-fidelity bug only.

**Done looks like:** a transform that clears `requestBody.required` for
operations whose body schema is nullable, or an upstream fix / version bump
that respects schema nullability. A post-emit transform confined to
`apps/api/scripts/emit-openapi.ts` was rejected: the served `GET
/openapi.json` route and the drift test both build the document from
`app.swagger()` directly, so a transform living only in the emit script would
make the served document and the checked-in file disagree. The fix instead
hooks `@fastify/swagger`'s own `transformObject` option, so every consumer of
`app.swagger()` sees the same corrected document. Whichever path, the CI
drift check must still pass deterministically. (A possible follow-up: file
this behavior as an upstream `@fastify/swagger` issue.)

## BL-8

**No `idle_in_transaction_session_timeout` on the app DB role, so a leaked session can pin the sync horizon.**

The catalog sync token (Spec 03.3) is `pg_snapshot_xmin(pg_current_snapshot())`,
which is held back by any transaction that has performed a write and not yet
ended. A session that wrote and then leaked "idle in transaction" (a bug, a
crashed handler that never released its connection) would keep the horizon
pinned indefinitely, so every delta would re-send all rows stamped at or above
it. This is extra payload, **never a correctness gap** (Spec 03.3 §6.6) — which
is why it was not shipped with the fix.

**Why deferred:** independent infrastructure hardening with no schema or code
dependency on migration `0004`; Spec 03.3 §6.6 / §8 recommended it as a small
separate change. Legitimate long transactions (the catalog seed's 60 s
transaction) widen the re-send window regardless of this setting, so it bounds
only the leaked-session variant.

**Done looks like:** `ALTER ROLE <app role> SET idle_in_transaction_session_timeout
= '30s'` (or a similar bound) applied to the Neon connection role and recorded in
`docs/runbooks/first-deploy.md` (and in the Spec 15 AWS/RDS provisioning). Before
applying, confirm the catalog seed — a multi-statement, Node-driven transaction
run under `DATABASE_URL` — never sits idle between statements for longer than the
bound, or run it under a role that is exempt.

## BL-9

**Restore-epoch hardening for sync tokens has a hard deadline: before the Spec 15 (Neon → AWS) data cutover.** *(Note 2026-10-24: Spec 15 became production on Google Cloud with its own new Neon project, so there is no Neon → AWS cutover; the deadline now attaches to any future move or restore of a database that clients hold tokens for.)*

Spec 03.3 D27 deferred the restore-epoch (a `sync_epoch` table and a `1.<epoch>.<xid>`
token, plus a runbook step to bump the epoch after any point-in-time or branch
restore). The `410` future-token check catches a client holding a token from
before a restore *unless* the new cluster's xid counter has already caught back
up to that stale token. A Neon → AWS move is a cluster change that resets the xid
space under every stored client token, so "restores are rare" does not cover it.

**Done looks like:** before the Spec 15 data cutover, either land the epoch, or
make the server answer `410` to every `1.` token (bumping the version prefix does
this with no schema change) so clients resync once. Spec 15 must list this as an
explicit cutover step. Earlier, if a database or branch restore is ever performed
against an environment with real clients holding tokens (currently none).

## BL-10

**A malformed percent-encoded URL gets Fastify's plain-JSON 400, not problem+json.**

Reproduced 2026-09-28 with `app.inject` against `buildTestApp`:
`GET /v1/workouts/%E0%A4%A` (or `/v1/me%`) answers

```
400 application/json
{"error":"Bad Request","code":"FST_ERR_BAD_URL","message":"'/v1/workouts/%E0%A4%A' is not a valid url component","statusCode":400}
```

Fastify rejects the URL in its router (`onBadUrl`) before any hook or the error
handler runs, so `registerErrorContract` never sees it. The `FST_ERR_BAD_URL`
branch in `normalizeError` (`src/errors/problem.ts`, the "any other 400"
`BadRequestError` case) is therefore unreachable for this input. Consequences:
- The body breaks the RFC 9457 contract (Spec 01 §5): wrong media type, and no
  `type` / `title` / `instance` for a client to act on.
- It echoes the raw request path back in `message`. The Spec 01 convention is a
  fixed, generic `publicDetail`, and the `validation-error` mapper deliberately
  never reflects submitted values.
- Found during #28: the 400 can't honestly be documented in `openapi.json` until
  it is actually problem+json. #28 left it out rather than document a response
  the server doesn't send.

Low practical impact: real clients build URLs from ids they were given, so only
a hand-crafted or buggy request hits this.

**Why deferred:** #28 was documentation-only; fixing this changes runtime
behaviour on the error path.

**Done looks like:**
- A `frameworkErrors` handler in the `Fastify({...})` options in `app.ts` maps
  `FST_ERR_BAD_URL` (and any other framework error that bypasses the handler) to
  `problemResponse(reply, new BadRequestError(...))`, so the response is
  `application/problem+json` with the generic `bad-request` detail.
- A test asserts the status, the media type, and that the raw path is not echoed.
- 400 `bad-request` is added to the central `/v1` groups in
  `src/openapi/problem-responses.ts`, at least for every route with `params`
  (and possibly all `/v1` routes, since any path can be malformed). Then the
  `openapi-problem-matrix.test.ts` matrix is updated and `openapi.json` is
  re-emitted.

## BL-11

**`POST /v1/workouts` echoes `clientGeneratedId` in a different case than an upper-case client sent.**

Found 2026-10-01 while reviewing the set idempotency key (Spec 05.1 D15).
`CreateWorkoutSchema.clientGeneratedId` is `z.guid()`, which accepts upper-case
hex, but the `uuid` column returns it lower-cased. A client that mints
upper-case UUIDs (for example iOS `UUID().uuidString`) therefore reads back a
key that is not string-equal to the one it sent. Replay detection itself is
unaffected: Postgres compares `uuid` values, not their text.

**Why deferred:** the web client mints lower-case keys (`crypto.randomUUID()`),
so nothing is affected until a native client exists.

**Done looks like:**
- `CreateWorkoutSchema.clientGeneratedId` is `z.guid().toLowerCase()`, as
  `CreateSetSchema` already is.
- `FakeWorkoutRepository` keys its replay map on the parsed value, and a route
  test posts an upper-case key and asserts the lower-case echo and a `200`
  replay.

## BL-12

**The catalog store has no test where a refresh overlaps another store write.**

**Status: Resolved (2026-10-02)** by [Spec 06.4](specs/06.4-session-screen-hardening.md)
AC12–AC15 (`apps/web/src/features/catalog/catalogStore.interleaving.test.ts`).
The tests found no defect. One transient gap is accepted rather than fixed
(06.4 D5): a **full pull** that started before `createCustom` replaces the rows
without the new one, which reappears when the follow-up refresh `createCustom`
already queues lands (AC13 pins both halves). A delta keeps it throughout (AC12).

Spec 06.0 handed Spec 06.1 a list of deferred items that included "store
interleaving test gaps" without enumerating them; Spec 06.1 D7 sent them on to
Spec 06.2. Reading `catalogStore.test.ts` on 2026-10-02: concurrent refreshes
are covered (AC16: two callers share one request; forced calls coalesce into one
follow-up) and `createCustom` is covered when nothing else is running (AC23:
insert locally, then re-sync). Not covered:

- a `createCustom` that resolves while a `refresh` is in flight (does the
  in-flight response, built before the new row existed, overwrite or drop the
  locally inserted row?);
- a `refresh` response that lands after a `recordPick` (do recents survive a
  merge or a full-pull replace?);
- a storage failure (AC11's flip to in-memory) that happens in the middle of
  either of the above.

This is a reading of the existing tests, not the original 06.0 reviewer's list;
confirm it against the 06.0 spec's AC list before relying on it.

**Why deferred:** Spec 06.1 does not change the store. Spec 06.2 wraps
`createCustom` in a write queue, which is where an interleaving bug would start
to matter.

**Done looks like:**
- Each case above has a store-level test using the existing deferred-promise
  pattern from AC16, written before 06.2 changes `createCustom`.
- Anything one of them turns up is fixed in the store, or recorded here as its
  own BL.

## BL-13

**"Save as routine" from a past workout.**

**Status: Fixed (Spec 10.9, 2026-11-30).** Save as routine in a finished workout's Workout
menu opens the routine editor pre-filled from that workout, with one planned row per logged
set ([Spec 10.9](specs/10.9-save-workout-as-routine.md)). It was out of scope for
[Spec 10.0](specs/10.0-routines-ui.md) (D6): a second entry into the editor that needs a
workout → draft mapping and a decision on what to carry.

## BL-14

**Duplicate a routine.**

**Status: Fixed (Spec 10.10, 2026-11-30).** Duplicate on a routine's page opens the routine
editor as a new routine pre-filled from it, named "{name} (copy)"
([Spec 10.10](specs/10.10-duplicate-routine.md)). It was a
[Spec 10.0](specs/10.0-routines-ui.md) non-goal; before it, a copy meant building the routine
again by hand.

## BL-15

**Spec 12: two `ExportControl`s are mounted at once, so the export UI and its live region are duplicated.**

**Status: Resolved (2026-10-18), not a defect.** `ConfirmDialog` renders its body only while
open (since Spec 06.1, 2026-10-02), so a closed dialog adds no second control or status region.
While the dialog is open the section's control is behind a `showModal()` dialog, which makes it
inert and hidden from assistive technology. Pinned by `apps/web/src/features/account/a11y.test.tsx`
("one export status region … (BL-15)"), which fails if the dialog body renders while closed.

Original report: found by an automated `/code-review` of the Spec 06.5 branch (2026-10-15).
`ProfileForm` shares one exporter between `AccountDataSection` and the delete dialog's
step 1 ([Spec 12](specs/12-account-lifecycle-ui.md) D13). `ConfirmDialog` renders its
children while closed, so both controls exist in the DOM, each with its own
`role="status"`. When an export finishes, a screen reader announces "Saved…" twice and
both controls show the download or error state; `getByRole("status")` is ambiguous in
tests.

**Done looks like:** the dialog's control is rendered only while the dialog is open (or
the live region lives in one place), with a test that exactly one status region exists
after an export.

## BL-16

**Spec 12: Escape during an in-flight `DELETE /v1/account` can bypass the settle window or leave a dead confirm.**

**Status: Resolved (2026-10-18), not a defect.** (a) is the behavior Spec 12 AC19 requires: the
settle guard stops the second tap of a Continue double-tap, and a reopen after a failure has no
Continue tap, so it does not re-arm (the existing AC18 test asserts it). (b) cannot happen: the
dialog's `busy` follows `mutation.isPending`, which stays true until the request settles, so a
dialog reopened mid-flight shows a disabled, `aria-busy` Continue and never reaches step 2. Pinned by
`DeleteAccountSection.test.tsx` ("reopening during the request … (BL-16)").

Original report (same source as BL-15):
`DeleteAccountSection.close()` resets the step and `settled` while the request may still
be in flight (`sending.current` true). (a) If the request then fails, the error handler
reopens at step 2 with `settled` true, and `confirmDisabled` / `busy` follow
`mutation.isPending` (already false), so Delete is enabled without the AC16 settle
window. (b) If the lifter reopens during the flight and walks to step 2, the confirm tap
is silently ignored because `sending.current` is still true, while the button looks
active.

**Done looks like:** `close()` is a no-op (or disables the confirm visibly) while a delete
is in flight, and a reopen after a failure restarts the settle window; one test for each
case.

## BL-17

**Spec 12: an export that fails with 403 `account-deleted` can reset to idle with no message.**

**Status: Resolved (2026-10-18).** `notifyIfAccountDeleted` now returns the `me` invalidation, and
the export mutation's `onError` returns it, so the `mutate()` callbacks run after the `me` refetch
has answered. The 403 stays quiet only when `meTookOver` (the `me` refetch itself failed with
`403 account-deleted`, or ended the session with a `401`); otherwise the generic "Couldn't prepare
your data." notice shows. Tests in `AccountDataSection.test.tsx` (12 AC10 block). The delete keeps
its old timing (it does not await the refetch): a delete 403 is "done" either way (AC19). Accepted:
if the delete's `me` refetch still answers 200, the dialog closes with no message and no swap; a
retry gets the same 403, and the next `me` fetch (reload) shows `AccountDeleted`.

Original report (same source as BL-15):
`useExportAccount` returns to `idle` on that failure and relies on the invalidated `me`
query flipping the app to the deleted screen. If the refetch returns 200 (a race or a
transient error), "Download my data" flicks back to idle with no file and no notice, so a
failed export looks like one that never ran.

**Done looks like:** the hook shows its generic failure notice unless `me` confirms the
account is deleted, with a test for the "`me` still 200" case.

## BL-18

**Spec 12: `contentDisposition.ts` truncates the download filename by UTF-16 code unit.**

**Status: Resolved (2026-10-18).** The 120 cap counts code points (a surrogate pair is never split),
dots and whitespace are stripped at both ends (Windows drops trailing ones), and a Windows reserved
device name (`CON`, `PRN`, `AUX`, `NUL`, `COM0-9`/`LPT0-9` incl. `¹²³`, `CONIN$`, `CONOUT$`, any
extension) falls back to the default name. Tests in `apps/web/src/api/contentDisposition.test.ts`.
Accepted: the cut can still split a grapheme cluster (an emoji + VS16, a ZWJ sequence, a combining
mark), leaving an odd-looking but valid name. The server names the export with ASCII only, so this
needs a hostile or broken header.

Original report (same source as BL-15, low):
Cutting a long `filename*=UTF-8''…` value at the length limit can split a surrogate pair
and leave a lone surrogate in the `download` name. Windows-reserved names (`CON`) and
trailing dots are also not handled.

**Done looks like:** truncation counts code points (or backs off a split pair), and the
reserved-name / trailing-dot cases are either handled or recorded as accepted.

## BL-19

**Request access / waitlist for closed sign-up.**

**Status: Open.** Deferred out of [Spec 17.3](specs/17.3-landing-page.md) (owner direction,
2026-10-17: the landing page is design only, with one Log in button). The owner wants
sign-up closed to strangers, with a waitlist to follow later. This needs its own API-first
spec (API, then UI), not a button on the landing page.

Design questions to settle first:
- **Storage.** A new table (for example `access_request`: id, email, created_at, status,
  decided_at, a note). It is not user-owned (no `user` row exists yet), so Spec 11's
  "a new user-owned table must cascade from `user`" rule and the purge test's table discovery
  need a deliberate exception or a retention/erase path. Email is personal data: DESIGN's
  privacy position and the export/purge story must say what happens to a waitlist row.
- **Public endpoint.** An unauthenticated `POST /v1/...` is the first `/v1` route without
  a user. Spec 05.2's limits are per user plus an IP budget (`clientAddress()`); a public
  write needs its own `writeGroup` and `ipBudget` (small, per IP and global), a duplicate
  email rule that does not reveal whether an address is already a user or already on the
  list, a `bodyLimit`, email validation, and bot resistance (a honeypot field, or a
  challenge) with its CSP and privacy cost. The error contract and OpenAPI opt-in
  (`config.published`) apply.
- **Approval path.** Options: an operator script in the `account:purge` style (dry run by
  default, `--confirm`) that lists pending requests and approves them; an Auth0 invite
  (Management API call or a manual "create user" in the dashboard) so the approved person
  gets a set-password email; or a self-serve approval screen (needs an admin role the app
  does not have). Smallest coherent: operator script plus a manual Auth0 invite, with the
  email as the join key.
- **What the page says.** The landing page currently promises nothing about access. A
  request form needs copy for the form, the confirmation ("we will email you"), the
  rate-limited and error states, and what an existing user sees (Log in stays the primary
  Button; the request control is secondary, a link-like control or a separate `/request`
  route). It must not become a product page.
- **Interaction with the Auth0 sign-up setting.** If the tenant's sign-ups are closed
  ("Disable Sign Ups" on the database connection, and no social connections), Log in cannot
  create accounts and invites are the only way in; if they are open, a waitlist is advisory
  only. Decide the tenant setting first (owner-side check in Spec 17.3 §12), and whether
  "Log in" on a closed tenant should explain itself when a stranger tries it (Auth0's own
  Universal Login message today).
- **Abuse and email.** Whether to send a confirmation email at all (needs a mail provider,
  a secret and a bounce story; not in the stack today), or to show the confirmation on
  screen only and notify the operator by reading the table.

**Done looks like:** a numbered spec pair (API, UI) with the table, the public route and its
limits, the approval path and the landing copy decided; the Auth0 sign-up setting recorded
as a decision; the purge/export implications written down.

## BL-20

**Restyle `AuthError` on the front door.**

**Status: Done (2026-10-19, `fix/bl-20-auth-error-front-door`).** Owner chose the title card
(option A of the mockups): `AuthError` renders on `FrontDoor` with the name decorative
(`aria-hidden`, not a heading), so the screen's `h1` is "Couldn't sign you in." in ink on the
line, then "Your workouts are safe." in muted, then Auth0's `error_description` verbatim as
"Details: …" in small muted text (any length, breaks anywhere; no line when absent), and "Try
again" as the one block primary `Button`, still to `/?signin`. Test ids unchanged. The harness
captures it as `00c-auth-error` (both themes and devices) plus `00d` long / `00e` no detail on
the phone, and runs the front-door layout check on each.

Deferred out of [Spec 17.3](specs/17.3-landing-page.md) (D14, owner
2026-10-17). After 17.3, `Landing` and `ResumingSession` share the `FrontDoor` title card, but
`screens/AuthError.tsx` ("Couldn't sign you in", Auth0's `error_description`, a "Try again"
button to `/?signin`) is still the unstyled Spec 04.0 placeholder. It shows only after a
canceled or failed login, so it is rarer than the other two, but it is the screen a lifter
sees when something went wrong.

Design questions to settle first:
- Whether it reuses `FrontDoor` (name, hairline, the message as the line, "Try again" as the
  one primary Button) or reads as an error first (the name smaller, the message in ink).
- How to show Auth0's `error_description`, which is free text of unknown length and wording:
  verbatim under a plain sentence, or only for some error codes.
- `Try again` must keep going to `/?signin` (the hint-cookie loop guard, Spec 04.0 AC6).

**Done looks like:** `AuthError` on the front-door design with its behavior and test ids
unchanged, captured by the screenshot harness in both themes.


## BL-21

**Attacker text on the sign-in error screen.**

**Status: Open.** Found by the BL-20 security review (2026-10-19); owner chose to log it and
ship BL-20 as is. Pre-existing since Spec 04.0, but BL-20 makes it look more official.

A crafted link such as `/callback?error=x&error_description=<any text>` with no `state`
parameter shows the attacker's text on `AuthError` as "Details: …". Without `state`, the Auth0
SDK's `hasAuthParams` is false, so `useAuth0().error` is never set and `Callback`
(`apps/web/src/auth/Callback.tsx`) falls back to the raw URL parameter. With `state`, the SDK
rejects the link and its own "Invalid state" message wins, so an attacker just leaves `state`
off.

Impact is text only: React renders it as plain text (no link, no script). The risk is a
phishing-style sentence ("call support at …") shown under the app's name, right after "Your
workouts are safe."

Options:
- Show the URL's `error_description` only when a `state` parameter came with it; keep showing
  `useAuth0().error.message` as now.
- Cap its length (about 200 characters).
- Map known Auth0 `error` codes to fixed copy and drop the free text.

**Done looks like:** a crafted `/callback` link without `state` cannot put arbitrary text on
the screen, with a test that names BL-21; the `auth-error` / `auth-error-detail` test ids and
the `/?signin` Try again are unchanged.


## BL-22

**Logs are not in Loki, so trace → logs is a manual search.**

**Status: Open.** Deferred by Spec 13.0 (D9, 2026-10-20). pino keeps writing to stdout and
Render's log stream; Spec 13.0 only adds `trace_id` / `span_id` to each line. To go from a
trace to its logs you copy the trace id and search the terminal or Render's logs.

**Why deferred:** shipping logs needs an OTLP log pipeline (pino → OTLP) or a Render log stream
into Loki, which did not fit Spec 13.0's one session.

**Done looks like:** API log lines reach Loki (Grafana Cloud on staging, a Loki container in the
local stack), and a Grafana trace → logs link opens the request's lines from a Tempo span.

## BL-23

**Grafana Cloud dashboards and alert rules are imported by hand.**

**Status: Open.** Deferred by Spec 13.0 (D8, 2026-10-20). `ops/grafana/` is provisioned from
files locally, but Grafana Cloud has no file provisioning, so the runbook imports the two
dashboards and recreates the three alert rules by hand. A later edit to `ops/grafana/` must be
re-imported.

**Done looks like:** dashboards, alert rules and the contact point are managed as code (the
Terraform `grafana` provider) in Spec 15, applied by CI. *(Note 2026-10-24: Spec 15 shipped without it and
never applies Terraform from CI (its D13); this now belongs to a later spec.)*

## BL-24

**No synthetic uptime check on staging.**

**Status: Open.** Deferred by Spec 13.0 (D7, 2026-10-20). A frequent check would keep Render's
free instance awake about 730 of the workspace's 750 free hours. Until then, the CI
post-deploy smoke is the "deployed and up" signal, and no alert says "API is down".

**Done looks like:** Grafana Synthetic Monitoring (or an equivalent) checks `/healthz` on the
non-sleeping prod service, with an alert, in Spec 01.1. *(Note 2026-10-24: Spec 01.1 is superseded by
Spec 15; the production half of this item is BL-29.)*

## BL-25

**DB connection-pool metrics rest on a deprecated Prisma preview.**

**Status: Open (bridged).** Deferred by Spec 13.0 (D11, 2026-10-20). Since Spec 13.3 (2026-11-06)
the pool gauges and wait counters (`sin_db_pool_*`) come from Prisma's deprecated `metrics`
preview (`$metrics.json()`, still in 6.19.3, removed in 7.0), gated so a read never starts the
engine. `prisma-metrics-guard.test.ts` fails on an upgrade that drops it.

**Done looks like:** before or with the move to Prisma 7, the pool source moves to `pg.Pool`
observable gauges through a Prisma driver adapter (busy `totalCount − idleCount`, waiting
`waitingCount`; wait time from the pool's own timing), keeping the `sin_db_pool_*` names, Views
and dashboard panels unchanged.

## BL-26

**No counters for rejected catalog writes.**

**Status: Open.** Split off BL-5 on 2026-10-22 (#27). Spec 03.2 §9 wanted rejection counters
(limit reached, retired, immutable) on the catalog write endpoints. BL-5 fixed only the log
severity: a 4xx now logs at `info` as `request rejected` with its `slug`. The counters did not
come with it, because a new metric and its attributes go through the Spec 13.0 telemetry
allowlist (`telemetry/allowlist.ts`, `telemetry/views.ts`) with a test. Until then, the
`request rejected` lines are the only way to count them.

**Done looks like:** a counter of rejected writes with `slug` as its only attribute (from the
fixed set of problem slugs, never user input), added to the allowlist with its test, and a
Grafana panel if one is wanted.

## BL-27

**No nightly backups of the production database.**

**Status: Open.** Deferred by the Spec 15 design (2026-10-23). Production runs on its own Neon
free project, and Neon free's point-in-time restore window is short. Until a backup exists, a
mistake found after that window (a bad migration, a purge run against the wrong database) cannot
be undone.

**Done looks like:** a scheduled job (for example a GitHub Actions cron running `pg_dump` against
the direct URL) writes a dump to storage the owner controls and keeps the last few copies; the
runbook has a restore drill that was run once.

## BL-28

**Production is not limited to the owner.**

**Status: Open.** Deferred by the Spec 15 design (2026-10-23). Production uses the existing Auth0
tenant and a new SPA application, and the front door offers sign-up like staging does. Anyone
who finds the Firebase address can create an account and use the free-tier quota.

**Done looks like:** sign-up on the production application is closed or allow-listed to the
owner (an Auth0 setting or a post-login Action rule), with a check in the runbook that a second
account is refused.

## BL-29

**No uptime check on production.**

**Status: Open.** Deferred by the Spec 15 design (2026-10-23). The deploy workflow smokes
production once, at release. Nothing emails the owner if production goes down afterward. Cloud
Run scales to zero, so a check must be infrequent enough to stay inside the free tier (a check
every few minutes is fine for a service that bills per request). Supersedes the Spec 01.1 half of
BL-24 for production.

**Done looks like:** a free uptime check (Google Cloud Monitoring or an external one) calls
`/healthz` on the production API and emails the owner when it fails twice in a row.

## BL-30

**Staging and production can drift apart.**

**Status: Open.** Deferred by the Spec 15 design (2026-10-23). Auth0 (two applications in one
tenant, the Action, callback URLs) and Neon (two projects) are configured by hand for staging and
for production, so a setting changed on one side is easy to forget on the other.

**Done looks like:** a short checklist in the runbook that lists every hand-set value in both
environments side by side, with a note to run it after any Auth0 or Neon change; or those
settings moved into Terraform, whichever is cheaper.

## BL-31

**Nobody watches for free-tier term changes.**

**Status: Open.** Deferred by the Spec 15 design (2026-10-23). Google gives 30 days' notice of a
change to the free tier. The $1 budget alert is the backstop, but it only fires after money is
spent.

**Done looks like:** the owner is subscribed to the Cloud Run, Artifact Registry, Secret
Manager and Firebase Hosting change notices (or a quarterly reminder to read the pricing pages
exists), and the runbook says where the free-tier limits Spec 15 relies on are written down.

## BL-32

**A cold launch on weak Wi-Fi may be slow.**

**Status: Open.** Deferred by the Spec 15 design (2026-10-23). A cold start of the production
API (scale to zero) and the Auth0 round trip of a Home Screen cold launch (tokens are memory-only)
add up. Each is a few seconds on a good connection and unmeasured on a weak one.

**Done looks like:** the cold-launch time is measured on the phone over weak Wi-Fi and written
down. If it is too slow, the options are decided from the numbers (a `min-instances 1` costs
money; a warm-up request from the landing page costs none).

## BL-33

**Production shares the staging Auth0 tenant.**

**Status: Open.** Deferred by the Spec 15 design (2026-10-23). Production has its own SPA
application inside `dev-gncuqvfir0wv0t4l`, so users, connections and tenant settings are shared
with staging, and a tenant-level mistake affects both.

**Done looks like:** a separate production Auth0 tenant (own API, SPA application, M2M
application, post-login Action), the production values in Secret Manager and the `production`
GitHub Environment switched over, and the runbook updated. Users do not carry over; the owner
signs up again.

## BL-34

**Production has no custom domain.**

**Status: Open.** Deferred by the Spec 15 design (2026-10-23). The app lives at the `*.web.app`
and `*.run.app` addresses. A domain costs about $10–15 a year and is the one accepted spend.

**Done looks like:** a domain mapped to Firebase Hosting (web) and Cloud Run (API); the new
origins added to the Auth0 production application (callback, logout, web origins), the API's
`WEB_ORIGIN`, and the CSP `connect-src` together, with the parity test updated and runbook D4.d
re-run.

## BL-35

**Removing an exercise mid-workout once threw the lifter out of the workout screen.**

**Status: Open.** Reported by the owner on 2026-10-27, not yet reproduced (a second try worked).
The workout was started from a routine and was mostly logged. Removing one exercise closed the
live workout screen and went back to Workouts.

**2026-11-28 (BL-35 PR):** two paths are fixed, but neither explains the report, so this stays open.
- **Fixed:** a `404` on a write while the workout was still active cleared the drafts and the rest timer and showed "out of date". The gone path now re-reads first and stays quietly.
- **Fixed:** a removed exercise's queued sets were sent after the remove, failed as "couldn't be saved" and locked Finish. Remove now drops them.
- **Still unexplained:** the owner saw no message on screen (asked 2026-11-28). Both fixed paths showed one, and so does the Start screen after a real gone ("That workout was already finished or removed."). A Start screen with no message needs `/active` to answer no workout without a write failing first. Reading the code doesn't show how a remove could do that. If it happens again, note the time and whether the workout is still in History.

**What can close the screen:** the remove itself can't. `remove-exercise` treats a `404` as
success (`sessionErrors.ts`). But `create-set`, `update-set` and `update-note` map a `404` to
`{ type: "gone" }`, and `EntryRow` / `SetEditSheet` / `ActiveSession` then call `gone("gone")`,
which clears the drafts and rest timer and hands back to Workouts. The most likely race: a set
log, set edit or note on the exercise being removed is still in flight (or retried) when the
remove lands. The server answers `404` because the exercise row is gone, and the screen reads
that as "the whole workout is gone." Other candidates to rule out: a section action's `onGone`,
and the `unavailable` path's refetch briefly seeing no active workout.

**Probably no data was lost:** the gone path refetches `/active`, and if the workout is still
active `WorkoutsScreen` shows "Your workout was out of date, so it has been reloaded." and the
lifter can go back in. Still worth checking which notice showed, and that the other exercises'
sets were intact. *(2026-12-06, minor 1087: that notice was retired in #467, issue #442; since the 2026-11-28 fix the gone path re-reads first and stays on the live screen while the workout is active.)*

**Done looks like:** a test that removes an exercise while a set write on it is pending, and
the screen stays put. A `404` from a set or note write on an exercise that is no longer in the
cached workout refetches and drops the stale write; it never takes the gone path. The gone
path runs only when a refetch confirms the workout is no longer the active one.

**2026-12-05 (#400):** the two gaps the BL-35 reviews deferred (minors 807, 808; issues #412, #411) are fixed: a set logged on a just-removed card is done, not failed, and any read that lands from the server lets go a removed exercise's failed sets, not only the one re-read a landing set could cancel. The report itself is still unexplained.

## BL-36

**Moving an exercise or changing a superset mid-workout feels slow.**

**Status: Fixed (Spec 10.8, 2026-11-30).** Reported by the owner on 2026-10-27. A separate issue from BL-35. A move or superset tap now redraws the list at once from its plan and sends its PATCHes in the background, still one at a time; taps queue, reads of the workout wait until the queue drains, and a failure puts the list back and re-reads it. The measurement step below was skipped (owner, 2026-11-29): the fix doesn't depend on the numbers. A batched regroup endpoint (one round trip) was considered and left for later; revisit if background sending causes trouble.

**Why it was slow:** session regroups are pessimistic and online-only by design (Spec 10.1).
`planSessionChange` produces an ordered list of `PATCH /v1/workout-exercises/{id}` calls,
`useRegroup` sends them **one at a time** (group patches first, position last), and the screen
changes only after the server answers and `/active` is re-read. A move or link that touches
several exercises therefore costs several round trips plus a refetch. On staging, Render's free
plan and Neon add latency to each one.

**Done looks like:** the delay is measured first (round trips per action and time per round
trip, on the phone). Then the fix is chosen from the numbers: show the new order or grouping
right away and roll back on failure; or one batched regroup endpoint so an action is one round
trip; or both. Whatever is chosen must keep Spec 10.1's guarantees (minimal patches, untouched
groups keep their numbers, a failure leaves a consistent list).

## BL-37

**At 200% text the steppers squeeze their number field.**

**Status: Fixed (Spec 17.14, 2026-11-29).** Found by Spec 17.13 AC19's zoom pass on 2026-11-13 (`mobile-200pct/z1-workout`, `z3-edit-sheet`); Spec 06.7's refused finish (`z12-refused`) reopens z1's screen and carries the same rows. Below 13.5rem a stepper puts its number on top at full width with − and + under it, and the panel's rest slot moves to the first measure's label line; the zoom pass (now also at 144%) has no stepper finding and its BL-37 rows are removed.

**What is wrong:** the stepper row is − input + with 56 px buttons whose step text ("−2.5") grows with the font, and
the current-set panel keeps the rest readout beside the label. At 390 × 844 with the root font at 200%, the workout
panel's Weight and Reps inputs are 18 px wide (the value can't be read or tapped), the label column wraps the
exercise name and set line into a narrow strip, and the edit sheet's Weight and Distance fields clip "24" and "40" (a carry, 24 kg · 40 m).

**Why deferred:** no single rule fixes it. The panel needs a large-text layout (the readout under the label, the
buttons above or beside a full-width field, or the step text dropped to "−" / "+"), which is a design decision.

**Done looks like:** at 200% text every stepper's input is at least 44 px wide and shows its whole value, on the
panel and in the sheets; the zoom pass has no BL-37 finding on `z1-workout`, `z3-edit-sheet` or `z12-refused`, and the `ZOOM_KNOWN` rows for
BL-37 are removed.

## BL-38

**At 200% text the routine editor's item rows collapse to a 27 px column.**

**Status: Fixed (Spec 17.14, 2026-11-29).** Found by Spec 17.13 AC19's zoom pass on 2026-11-13 (`mobile-200pct/z8-routine-editor`). Below 14rem an item's summary takes the card's width and Options goes under it; the zoom pass has no `z8-routine-editor` finding and its BL-38 rows are removed.

**What is wrong:** each item's summary button shares its row with the item's other controls, which keep their
size as the text grows, so at 390 × 844 with 200% text the button is 27 px wide and over 1,000 px tall: a word per
line.

**Why deferred:** the row needs a large-text arrangement (the controls under the summary, or in a menu), not a
one-line rule.

**Done looks like:** at 200% text each item's button is at least the screen's width minus the controls' own row,
reads a few words per line, and the `ZOOM_KNOWN` rows for BL-38 are removed.

## BL-39

**At 200% text a sheet row's three buttons clip "Delete set" and "Cancel".**

**Status: Fixed (minors PR H, minor 490, 2026-11-15).** Found by Spec 17.13 AC19's zoom pass on 2026-11-13 (`mobile-200pct/z3-edit-sheet`). A row button is never narrower than its label (`min-width: fit-content`), so at 200% text the row wraps (Delete set on its own line) instead of clipping; the harness's sheet-row check passes on `z3-edit-sheet` and the `ZOOM_KNOWN` rows are removed.

**What is wrong:** the row gives danger, Cancel and the primary equal shares of the width (Spec 17.10). At 390 px
with 200% text a third of the row is narrower than "Cancel", so the text runs past the button's edge.

**Why deferred:** the row's wrapping rule (a button that doesn't fit takes its own line, or the danger action moves
to the body) belongs with Spec 17.10's row and changes every sheet.

**Done looks like:** at 200% text no row button is clipped (the harness's sheet-row check passes on
`z3-edit-sheet`), and the `ZOOM_KNOWN` rows for BL-39 are removed.

## BL-40

**iPad large text.**

**Status: Open.** Left out of Spec 17.14 on 2026-11-28 (design call, approved with the design).

**What is wrong:** the app follows the iPhone's Text Size slider (`ui/textSize.ts`), but only on an iPhone: the guard
needs the user agent's `iPhone` token, and iPadOS Safari reports a Mac user agent, so an iPad keeps 16 px whatever its
own Text Size says. Everything in 17.14 was measured on iPhones.

**Why deferred:** an iPad lays out like a desktop, and media-query `rem` doesn't follow the root size, so at about 135%
text an iPad would keep the tablet and two-pane layouts with larger text inside them. The harness never checks those
layouts at large text. The same holds for an iPhone in landscape at 48rem or wider (a 932 px Pro Max gets the tablet
layout, since media-query `rem` stays at 16 px), which does get the larger text.

**Done looks like:** the guard admits an iPad (a reliable test for iPadOS Safari, still failing closed on a Mac), the
harness's desktop pass gains a config at 135% text on the tablet and pane widths with no findings, and the iPad is
checked by hand at the slider's top step.

## BL-41

**The screenshot harness is slow, and two runs never match byte for byte.**

**Status: Open.** Raised by Carol on 2026-12-02 during refactor PR 8a's screens comparison. Steps 1 and 2 are done
(issue #459: the fixed clock, the store and `screens:compare`; see `apps/web/scripts/screens/README.md`); step 3
(parallel runs) stays open.

**What is wrong:** `pnpm --filter @sin/web run screens` (`apps/web/scripts/screens/capture.mjs`) runs in one browser,
one step after another: the four theme × viewport combinations, then `zoomPass`, then `desktopPass`, about 1,900 PNGs.
Several of its 38 fixed waits are real time and repeat in each combination: 9 s for the sign-out guard
(`SYNC_WAIT_MS` is 8 s), 3 s, 1.5 s, and five 700 ms waits past the log bar's double-tap window. A no-behavior-change
PR runs it twice (its base and the branch) and byte-compares the shots. Live clocks, timers and the sync spinner draw
differently on every run, so about 260 PNGs differ between two runs of the same code, and each comparison has to sort
that noise from a real change by hand (refactor PR 7b: 265; PR 8a: 258).

**Why deferred:** the harness works; this is a speed and signal improvement, and it is new work.

**Done looks like:**
1. **Reuse the base run.** A run is kept under the git tree hash of what it draws (`git rev-parse HEAD:apps/web`, plus
   `packages/`), and a comparison skips the base run when a kept run matches. Most PRs start from a main whose web tree
   an earlier run already captured, so this roughly halves a comparison.
2. **A fake clock.** The harness installs Playwright's controlled clock (`page.clock`) and fast-forwards the waits that
   wait on the app's own timers (the sign-out guard, the double-tap window, the rest timer). Waits on the browser
   itself (layout, scrolling, focus) stay real. Clocks, timers and the spinner then draw the same on every run, so two
   runs of the same code produce no differing PNGs, and a clean refactor's comparison is zero files.
3. **Optional, only if 1 and 2 aren't enough:** run the four combinations and the zoom and desktop passes in parallel
   contexts or processes. A layout check that measures timing could flake under CPU contention, so this needs a few
   trial runs first.

## BL-42

**A live workout with sections draws its set panel's steppers stacked on a 320 px phone at normal text size.**

**Status: Open.** Found on 2026-12-08 by minors PR AG's new zoom shot `z16-result-amrap` (minor 813), which opens the
AMRAP result sheet over the timed live workout (`D.activeTimed`). Carol chose to log it here with two `ZOOM_KNOWN` rows
and fix it in its own PR.

**What is wrong:** at 320 × 568 with a 16 px root (`mobile-320-reflow/`), the panel's Weight and Reps steppers behind
the sheet measure 13.25rem, under the `stepper` container's 13.5rem threshold, so they take the stacked layout. Spec
17.14 says no container stacks at a 16 px base. The unsectioned live workout (`z1-workout`) passes at the same size, so
the sectioned list leaves the panel about 4 px less width. No zoom shot showed a sectioned live workout before
`z16-result-amrap`, so the run never caught it.

**Why deferred:** AG changes only the screenshot harness; this is app CSS and needs its own check on a phone.

**Done looks like:** at 320 × 568 and 16 px, a sectioned live workout's panel draws its steppers in one row, the two
`ZOOM_KNOWN` rows for `light/mobile-320-reflow/z16-result-amrap` are removed, and the run stays green.

## BL-43

**A Sentry tunnel, if web error reports go missing.**

**Status: Open, a pointer.** Spec 13.1 O3 (owner, 2026-12-14) chose no tunnel: the browser sends reports straight to
Sentry's ingest host, so an ad blocker on a lifter's device may drop them. Details and the rejected tunnel design are in
Spec 13.1 §6.5.

**Done looks like:** decided again only if web reports seem to be missing (for example, a failure seen in the API's
logs from the web with no matching `si-web` event).

## BL-44

**Source maps for the API.**

**Status: Open, a pointer.** Spec 13.1 D13: the API's code is plain `tsc` output, so its event frames already name
`dist/` files and lines, and the release is the commit to check out. Maps would only map `dist/*.js` back to
`src/*.ts`.

**Done looks like:** revisited if a bundler or minifier is ever added to the API build.

## BL-45

**An on-device buffer for web error reports made offline.**

**Status: Open, a pointer.** Spec 13.1 D19 / O4 (owner, 2026-12-14): a report made while the device is offline is
dropped. A buffer would store event data on the phone and add code, for failures that mostly show up again online.

**Done looks like:** decided again only if offline-only failures turn out to matter (the outbox already protects the
data itself).
