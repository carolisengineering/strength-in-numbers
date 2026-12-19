# First deploy — API to Render staging (Spec 01 §11)

One-time setup to get `apps/api` running on Render staging with a real Auth0
tenant, and to make the CI post-deploy smoke pass. After this, deploys are just
pushes to `main`.

Do everything in **one Auth0 tenant** (Parts A–D), prove the pipeline end to end.
Production is **Part F** (Spec 15): a Google Cloud project, using this same tenant with its own
production applications (Spec 15 D7; a separate tenant is BL-33).

**Prerequisites:** an Auth0 account, a Render account, admin on the GitHub repo.
`main` merged (PR #1).

### Tenant naming & plan (read once)

- **Use the tenant Auth0 auto-created at signup** (name like
  `dev-xxxxxxxxxxxx`). You **cannot rename** it, and its name forms the issuer
  URL. That is fine — local dev and staging are meant to share one tenant
  (Spec 01 §12 Q1).
- Set **Settings → General → Friendly Name** to `SiN staging` — a dashboard label
  only; it does not change the tenant domain.
- The tenant's environment tag will be **Development** — leave it.
- **Do not upgrade to a paid plan.** Production uses this tenant too (Part F7, Spec 15 D7); a
  separate production tenant is BL-33.
- Below, **`<tenant>.us.auth0.com`** means your real tenant domain, shown in the
  dashboard's top-left tenant switcher — e.g. `dev-gncuqvfir0wv0t4l.us.auth0.com`.

---

## Part A — Auth0 (your one tenant)

In the tenant from signup (Friendly Name `SiN staging`, US region), create three
things: an **API** (A1), a **Machine-to-Machine app** (A2), and a **post-login
Action** (A3).

### A1. API (the token audience)

Left nav → **Applications → APIs** → **Create API**. Fill the three fields, leave
everything else default:

| Field | Value |
|---|---|
| Name | `strength-in-numbers API` |
| Identifier | `https://api.strengthinnumbers.app` |
| JSON Web Token (JWT) Signing Algorithm | **RS256** |

- **Identifier** becomes `AUTH0_AUDIENCE`. It is a logical id, **not** a URL that
  has to resolve — type it exactly, don't let the browser "fix" it. Keep it
  identical across tenants forever.
- After creating, you land on the API's page. You do **not** need to touch its
  Settings, Permissions, or Machine to Machine Applications tabs here — A2 grants
  access from the app side.
- **Issuer** is `https://<tenant>.us.auth0.com/` — your exact tenant domain,
  **with `https://` and the trailing slash**. For the auto-created tenant that is
  e.g. `https://dev-gncuqvfir0wv0t4l.us.auth0.com/`. This is `AUTH0_ISSUER`; the
  config loader rejects it without the slash, and in production without `https`.
- Leave **Token Expiration** at the default (86400 s).

**Record now** (you'll paste these into Render in Part B and GitHub in Part C):

| Note it as | Value |
|---|---|
| `AUTH0_AUDIENCE` | `https://api.strengthinnumbers.app` |
| `AUTH0_ISSUER` | `https://<tenant>.us.auth0.com/` |

### A2. Machine-to-Machine application (CI smoke only)

This is the identity the CI smoke test uses to get a real token. It is **not**
how end users log in (that's Spec 04).

**Auth0 already made one for you.** Creating an API (A1) auto-creates a
**`strength-in-numbers API (Test Application)`** M2M app, already authorized for
that API. Use it — no need to create a second one:

1. Left nav → **Applications → Applications** → open
   **`strength-in-numbers API (Test Application)`**.
2. **Settings** tab → **Advanced Settings → Grant Types**: confirm **Client
   Credentials** is checked (default for M2M apps — it is).
3. Copy two values from Settings:
   - **Client ID**
   - **Client Secret** (click to reveal)

(If you'd rather have a dedicated, distinctly-named app for hygiene later —
**Create Application** → *Machine to Machine* → authorize for the API with no
scopes checked — that works identically. Not necessary now.)

A `client_credentials` grant with this app returns an access token with the
right `aud`/`iss` but **no `email` claim** (the A3 Action only runs on
interactive logins) — exactly what the smoke needs: `/v1/_authcheck` accepts it
(200), `/v1/me` rejects it (401).

**Record now** (these go into **GitHub**, not Render — Part C):

| Note it as | Value |
|---|---|
| `AUTH0_STAGING_M2M_CLIENT_ID` | the Client ID |
| `AUTH0_STAGING_M2M_CLIENT_SECRET` | the Client Secret |

### A3. Post-login Action (namespaced email claims)

This puts the user's email on the access token so the API can store it. Not
exercised by the smoke, but required before Spec 04, and cheap to do now.

1. Left nav → **Actions → Library** → **Create Action** → **Build from scratch**.
2. Name: `add-email-claims`. Trigger: **Login / Post Login**. Runtime: leave the
   default Node version. **Create**.
3. Replace the editor contents with exactly this:

   ```js
   exports.onExecutePostLogin = async (event, api) => {
     const ns = "https://strengthinnumbers.app/"; // == AUTH0_CLAIM_NAMESPACE
     api.accessToken.setCustomClaim(ns + "email", event.user.email);
     api.accessToken.setCustomClaim(
       ns + "email_verified",
       event.user.email_verified === true,
     );
   };
   ```

4. Click **Deploy** (top right).
5. Left nav → **Actions → Triggers** (older UI: **Flows**) → **post-login**
   (**Login**). Drag **add-email-claims** from the right-hand list into the flow
   between Start and Complete. Click **Apply**.

- Claims go on the **access token** (`api.accessToken`), not the ID token — the
  API never sees ID tokens.
- It runs only on interactive logins, so M2M tokens (A2) legitimately have no
  `email` — that's what the `/v1/me` → 401 smoke check proves.
- The namespace **must** equal `AUTH0_CLAIM_NAMESPACE` below, trailing slash and
  all, and must be a domain Auth0 doesn't own (not `*.auth0.com`).

**Record now:** `AUTH0_CLAIM_NAMESPACE` = `https://strengthinnumbers.app/`

### A4. Connections (optional now, needed for Spec 04)

**Skip for this deploy** — the smoke uses no interactive login. Before Spec 04,
come back to **Authentication → Database** (a `Username-Password-Authentication`
connection exists by default) and **Authentication → Social** for Google/Apple.

---

## Part B — Render (staging) + Neon Postgres

> **Cost: ~$0/mo.** Render's **free** web plan + **Neon**'s free Postgres. The
> trade: the web service spins down after ~15 min idle (~30–60 s cold start on
> the next request — the CI smoke polls `/healthz`, so it copes), and migrations
> are run **by hand** (B4) because free Render has no pre-deploy step. Upgrade
> path is in [`render.yaml`](../../render.yaml)'s header comment.

### B1. Neon Postgres (do this first — Render needs its URL)

1. Sign up at [neon.tech](https://neon.tech) (GitHub SSO is fine).
2. **Create project:** name `strength-in-numbers`, Postgres **16**, region
   **AWS us-west-2 (Oregon)** to sit near Render's Oregon. Default database name
   (`neondb`) is fine.
3. On the project dashboard → **Connection Details**. Copy the connection string.
   Use the **direct** connection (the one **without** `-pooler` in the host) —
   `prisma migrate deploy` needs a direct connection. It looks like:

   ```
   postgresql://<user>:<pass>@ep-xxxx.us-west-2.aws.neon.tech/neondb?sslmode=require
   ```

   Keep `?sslmode=require` on it — Neon requires TLS — and **append
   `&sslaccept=strict`** so the server certificate and hostname are verified
   (issue #8). The app backfills `sslaccept=strict` itself, but `prisma migrate
   deploy` (B4) reads the raw URL, so it has to be on the stored value too:

   ```
   postgresql://<user>:<pass>@ep-xxxx.us-west-2.aws.neon.tech/neondb?sslmode=require&sslaccept=strict
   ```

   Do **not** use libpq's `sslmode=verify-full`: Prisma's engine doesn't know it
   and silently downgrades to `prefer` (TLS optional); the app refuses to boot on
   it. B6 checks that strict validation actually works against Neon.

**Record:** `OWNER_DATABASE_URL` = that full string (it's a secret: your password
manager, never commit it, and never on the Render service). It's kept for migrations and
maintenance only: the API runs on the restricted `sin_app` login.

**On a fresh database, do B4 and "RLS rollout" step S4 now, before B2.** Since Spec 21.1
Phase C the API refuses the owner login and won't start until the restricted login
`sin_app` exists and has its password. B2 then uses the `sin_app` URL that S4 builds.

### B2. Create the Render service from the blueprint

Do **not** click "New Web Service" and fill the form by hand — that's the wall of
settings you don't want. The blueprint reads [`render.yaml`](../../render.yaml)
and sets almost everything.

1. Render dashboard → **New +** (top right) → **Blueprint**. (Or left nav
   **Blueprints → New Blueprint Instance**.)
2. **Connect GitHub** → authorize Render → pick
   **`carolisengineering/strength-in-numbers`**.
3. Branch: **`main`**. Render finds `render.yaml` at the repo root and previews:
   - web service **`si-api`** — runtime **image** (from `./Dockerfile`), **Free**
     plan, health check `/healthz`, auto-deploy on push.
   - env var group **`api-shared`** — 5 keys, values already set (incl. your
     `AUTH0_ISSUER`; committed in `render.yaml`).
   - **No database** — you're using Neon.
4. It will prompt for the one **`sync: false`** var: **`DATABASE_URL`**. Paste
   the **`sin_app` URL** from S4, not the owner string from B1.
5. **Blueprint Name:** `strength-in-numbers`. **Apply** / **Create Resources**.
6. Render starts the **first build**. It goes live once its boot check passes on
   `sin_app`; a log line starting `Refusing to start` says why it didn't.

### B3. Check `api-shared` values

Left nav → **Env Groups → `api-shared`**. These came from `render.yaml`; just
confirm:

| Key | Expected |
|---|---|
| `AUTH0_ISSUER` | `https://dev-gncuqvfir0wv0t4l.us.auth0.com/` — your tenant, trailing slash |
| `AUTH0_AUDIENCE` | `https://api.strengthinnumbers.app` |
| `AUTH0_CLAIM_NAMESPACE` | `https://strengthinnumbers.app/` |
| `WEB_ORIGIN` | `https://si-web-staging.onrender.com` — placeholder https origin until Spec 04. Must be non-empty, `https://`, host only (no path / trailing slash / `*`) or the service won't boot. |
| `LOG_LEVEL` | `info` |

`NODE_ENV=production` is on the service; `DATABASE_URL` is the service secret from
B2; `PORT` is injected by Render. Don't touch those.

### B3.5. Local machine prerequisites (first time running B4/B5 from a new machine)

B4 and B5 run pnpm commands from **your own terminal**, not CI. On a machine
that hasn't run this repo before, expect to hit these, roughly in this order:

1. **`zsh: command not found: pnpm`** — pnpm isn't installed. Activate it via
   corepack (bundled with Node), which reads the exact version pinned in the
   repo's `package.json` (`packageManager`):

   ```bash
   corepack enable
   corepack prepare pnpm@9.15.4 --activate
   ```

2. **`ERR_PNPM_UNSUPPORTED_ENGINE` — `Expected version: >=22 <23`** — the
   repo's `.npmrc` sets `engine-strict=true`, so pnpm refuses to run on the
   wrong Node major version. Install Node 22 via a version manager (nvm)
   rather than replacing your system/default Node:

   ```bash
   curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
   # open a new terminal, or: exec zsh
   nvm install 22
   nvm alias default 22
   ```

   If your shell rc exports another Node's `bin` onto `PATH` **after** the nvm
   block, it wins and silently keeps the old Node active even though
   `nvm alias default` succeeded. Put the nvm sourcing last, or add
   `nvm use default --silent` as the final Node-related line in the rc file.
   A Homebrew `node@22` install doesn't fix this on its own either — it's a
   keg-only formula Homebrew won't link onto `PATH` by default, so it just
   sits there unused; nvm is the one actually switching your active Node.

3. **`sh: tsx: command not found`** / **`WARN Local package.json exists, but
   node_modules missing`** — dependencies were never installed under this
   Node/pnpm. Run:

   ```bash
   pnpm install
   ```

4. **`Error [ERR_MODULE_NOT_FOUND]: Cannot find module
   '.../apps/api/node_modules/@sin/core/dist/index.js'`** — `packages/core` is
   a workspace package `apps/api` imports; its `dist/` only exists after it's
   built, and `pnpm install` does not build workspace packages. Build it once:

   ```bash
   pnpm --filter @sin/core run build
   ```

   (`pnpm run build` from the repo root builds every package in dependency
   order, if you'd rather not build `@sin/core` alone.)

Once these pass, B4/B5 behave as documented below.

### B3.6. Get a user access token (Auth0 CLI)

B5's seed check and the 0018 step 6 check call user routes, so they need a
**user** access token for the test user. Get one with the Auth0 CLI
(`brew install auth0/auth0-cli/auth0`):

1. `auth0 login`, signed in to tenant `dev-gncuqvfir0wv0t4l`.
2. `auth0 test token <spa-client-id> -a https://api.strengthinnumbers.app -s "openid profile email"`.
   `<spa-client-id>` is the web app's Auth0 application (Render →
   si-web-staging → `VITE_AUTH0_CLIENT_ID`); leave it out to pick the app
   from a list.
3. The first time, the CLI warns that the app doesn't allow callbacks to
   localhost and asks "Do you wish to proceed?". Answer yes: it adds
   `http://localhost:8484` to the app's allowed callback URLs for the login
   and removes it when done.
4. A browser window opens on the tenant's login page. Log in as the **test
   user**, go back to the terminal, and copy `access_token`.

(confirm) A one-time Auth0 dashboard step to authorize the CLI client may
also be needed. The steps above are what the CLI's own source shows.

Don't use `apps/api/scripts/smoke.ts`'s token: it's an M2M token with no
email claim, so every user route refuses it (`401 invalid-token`).

### B4. Run the migration against Neon (by hand) — **required, easy to miss**

Free Render has no pre-deploy step, so apply the migrations yourself. On a fresh
database that comes before the first deploy: the API won't start until `0020` has
created `sin_app` and S4 has given it a login. A later migration you forget shows up
differently: the service stays up, and only the statements that need the new schema
fail, as a **`500`** on those routes (and the CI `smoke` failing at that step).

Use the **owner login's** connection string, `OWNER_DATABASE_URL`. Since Spec 21.1
Phase C the `DATABASE_URL` on the Render service is the restricted `sin_app` login,
which cannot migrate; the maintenance commands read only `OWNER_DATABASE_URL` and
refuse a lone `DATABASE_URL`. Copy the owner string from Neon (Connection details,
the owner role, the **direct** host) or your password manager; don't hand-assemble it.
It must be the same database Render uses: Neon has *branches*; migrating `neondb` on
one branch while Render points at another is the classic trap, so compare the host
with Render's `DATABASE_URL` (service → **Environment**). B4 and B5 (and their verify
commands) all need the same value, so export it once for the shell session, from the
repo root:

```bash
export OWNER_DATABASE_URL='<the owner string, the direct host (no `-pooler` in its name), ending &sslaccept=strict>'
```

The string must carry `sslmode=require&sslaccept=strict` (B1): the Prisma CLI reads the raw URL, so the wrapper these
commands go through refuses one without them, rather than let the owner login connect with no certificate check.

An exported variable takes precedence over `apps/api/.env.owner` (Node's and tsx's
`--env-file` both leave already-set variables alone), so this safely overrides the
local Docker URL. **`unset OWNER_DATABASE_URL` when you're done** (end of B5a, or of B5 if
you skip it) so a later local command doesn't point at Neon by accident.

```bash
pnpm run db:migrate:deploy   # the repo-pinned Prisma, with DATABASE_URL set from OWNER_DATABASE_URL for that child only
```

Run it from the repo root with `pnpm`, never `npx prisma …` — `npx` fetches the
latest Prisma (a different major) instead of the repo's pinned one. The root
`.npmrc` makes pnpm use Node 22.23.4 even if your shell's `node` is another version.

Expect `N migrations found` and one `Applying migration …` line per migration
not yet on that database — on a fresh Neon branch that is every folder under
`apps/api/prisma/migrations/` (`0001_create_user`, `0002_create_exercise_catalog`,
…); on a later deploy only the new ones. Re-run anytime; it's idempotent. If it
hangs or fails `P1001` the Neon compute is probably resuming from idle — re-run.
**Repeat this one command whenever a later spec adds a migration**, before that
deploy serves traffic — i.e. before merging the PR that ships the code. **Do not
run it while `seed:catalog` (B5) is running**: a migration that touches
`exercise` (e.g. `0004`) would queue behind the seed's 60 s transaction, and the
seed's writes behind the migration. (This still honors Spec 01 §6.4 — migrations
never run on app boot.)

**Verify it landed** — any one of these:

- **CLI, no console needed** (same exported `OWNER_DATABASE_URL`):

  ```bash
  pnpm run db:migrate:status
  ```

  Expect `Database schema is up to date!` and every migration folder listed as
  applied. A `Following migration have not yet been applied` message means it
  didn't take (wrong branch/DB — see the trap above).

- **Neon console → SQL Editor** (this is the source of truth Prisma itself uses):

  ```sql
  select migration_name, finished_at, rolled_back_at
  from _prisma_migrations order by finished_at;
  ```

  One row per migration folder, `finished_at` set, `rolled_back_at` null.

  ```sql
  select * from "user";   -- 0 rows, and crucially NOT "relation does not exist"
  ```

- **Neon console → Tables** (left nav): `user` and `_prisma_migrations` appear in
  the `public` schema, and `user` has the `unit_preference` / `timezone` columns.

Confirm you're inspecting the **same Neon branch** whose connection string is on
the Render service — the branch selector is at the top of the Neon console.

### B5. Seed the exercise catalog (by hand, after B4) — Spec 03.1

Same reason as B4: no pre-deploy hook on the free plan, so the catalog seed is a
**manual release step** (Spec 03.1 §8 / §11, D12). It is idempotent — re-run it
on every deploy that touches `apps/api/prisma/catalog/*.json` (or just always;
an unchanged catalog reports everything `unchanged`). Same `OWNER_DATABASE_URL`
rule as B4: the owner string, the **direct** (non-`-pooler`) host — still exported
from B4.

```bash
pnpm --filter @sin/api run seed:catalog
```

Expect two JSON log lines: `catalog_files_validated` (counts of muscle groups /
equipment / exercises) and `catalog_seed_complete` with a summary like
`{"inserted":10,"updated":0,"retired":0,"unchanged":0,"skipped":0,…}`. A
second run shows `"unchanged":10`.

**If it exits 1** nothing was written: validation runs before the transaction,
and the transaction rolls back. The message names the offending `catalog_key`.
The two rules the seed enforces (Spec 03.1 §6.3): a live row's `name` /
`modality` never changes in place (retire the old key, add a new one), and
nothing is ever deleted (`retired: true` in the file; never drop the entry).

A `skipped` count > 0 or a `warn` line means a DB row has no file entry — that
is allowed (append-only), but check it was intentional.

**Verify it landed** through the running service (this is the check that proves
the seed hit the *same* database Render reads). `/v1/exercises` needs a bearer;
get one for the **test user** as in
[B3.6](#b36-get-a-user-access-token-auth0-cli). Then:

```bash
TOKEN='<access_token printed by auth0 test token>'
BASE=https://si-api-ft2f.onrender.com
curl -s $BASE/readyz                                          # {"status":"ready"} — may take 30–60s on a cold start
curl -s -H "Authorization: Bearer $TOKEN" $BASE/v1/exercises | jq '.exercises | length'        # 10
curl -s -H "Authorization: Bearer $TOKEN" $BASE/v1/exercises | jq '.exercises[].catalogKey'    # the keys from exercises.json
```

`0` / `[]` means the seed wrote to a different database than the service uses —
re-check the exported string against Render → Environment (branch included).
Equivalent DB-side check, Neon SQL editor on the same branch:
`select catalog_key, is_active from exercise order by 1;` → one row per file entry.

B6 exports its own `DATABASE_URL`.

### B5a. Rebuild personal records (by hand, after B4 + the Spec 07.0 deploy) — Spec 07.0

`personal_record` (migration `0008`, applied by B4) is a derived cache that the
finish / delete paths keep current from the 07.0 deploy onward. **Workouts finished
before that deploy have no rows until this step runs** (staging already has some).
Like B5 it is a manual release step: run it after `migrate deploy` and after the
code is live, with the same direct-host `OWNER_DATABASE_URL` still exported from B4.
Idempotent — re-run any time, and **always after a rollback window** (finishes and
deletes during a rollback don't update the table). Spec 07.5 Phase B needs it once more after `0022` and its deploy
(earlier sets get their `max_reps_at_weight` rows), and again right after any rollback of that phase
([0022](#0022--most-reps-at-a-weight-spec-075-phase-b)).

```bash
pnpm --filter @sin/api run records:rebuild            # every user
pnpm --filter @sin/api run records:rebuild -- --user <user-uuid>   # one account
```

Expect one `records_rebuilt` JSON line per user (`user_id`, `root_count`,
`record_count`) and a final summary. It takes the same per-user advisory lock as
the live path, so it is safe to run while the service is taking traffic. Verify
through the API: `GET $BASE/v1/personal-records` with a bearer (as in B5) returns
the test user's records, `[]` only if that user has no finished workouts with
eligible sets.

### 0010 — planned sets (Spec 09.1)

1. `OWNER_DATABASE_URL='<neon direct owner url>' pnpm run db:migrate:deploy` **before** merging 09.1; confirm with `db:migrate:status`.
2. Merge 09.1 (Render deploys the API).
3. Consistency check — expected `0`:

   ```sql
   SELECT count(*) FROM "routine_item" ri
   WHERE ri.target_sets IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM "routine_item_set" s WHERE s.routine_item_id = ri.id);
   ```

   Non-zero means an old-code routine save ran between steps 1 and 2. Re-run the guarded backfill (the `INSERT … SELECT` between `BACKFILL-BEGIN` / `BACKFILL-END` in `apps/api/prisma/migrations/0010_create_planned_sets/migration.sql`); it only fills items that have no rows.
4. Spec 10.2 (the UI) merges only after step 3 is clean.

### 0011 — routine sections (Spec 09.2)

1. `OWNER_DATABASE_URL='<neon direct owner url>' pnpm run db:migrate:deploy` **before** merging 09.2; confirm with `OWNER_DATABASE_URL='<neon direct owner url>' pnpm run db:migrate:status` (the 2026-10-04 incident: do not assume). Old code ignores the new tables and columns, so the migration safely precedes it.
2. Merge 09.2 (Render deploys the API; the static site redeploys in the same commit, so for a few minutes the new bundle's schemas require fields the old API does not send — accepted on staging, as in 0010).
3. Verify: `GET $BASE/v1/routines` shows `sections: []` and `sectionId: null` everywhere; `GET $BASE/v1/workouts/active` (or any `GET /v1/workouts/{id}`) shows `sections: []`, `routineNotes: null`. Consistency queries — both expected `0`:

   ```sql
   SELECT count(*) FROM "routine_item" ri JOIN "routine_section" s ON s.id = ri.section_id WHERE s.routine_id <> ri.routine_id;
   SELECT count(*) FROM "workout_exercise" we JOIN "workout_section" s ON s.id = we.section_id WHERE s.workout_id <> we.workout_id;
   ```

   There is no backfill and no rollout-window hazard: old code never writes the new columns, and no client creates sections until Spec 10.3.
4. Spec 10.3 (the UI) merges only after step 3 is clean.

### 0012 — workout planned duration (Spec 07.4 Phase B)

1. `OWNER_DATABASE_URL='<neon direct owner url>' pnpm run db:migrate:deploy` **before** merging 07.4 Phase B; confirm with `OWNER_DATABASE_URL='<neon direct owner url>' pnpm run db:migrate:status` (the 2026-10-04 incident: do not assume). Old code never reads or writes `planned_duration_s`, so the migration safely precedes it.
2. Merge Phase B (Render deploys the API; the static site redeploys in the same commit, so for a few minutes the new bundle's schemas require `plannedDurationSeconds`, which the old API does not send — accepted on staging, as in 0010 / 0011).
3. Verify: any `GET $BASE/v1/workouts/{id}` and the first page of `GET $BASE/v1/workouts` show `plannedDurationSeconds: null`. Consistency query — expected `0`:

   ```sql
   SELECT count(*) FROM "workout" WHERE planned_duration_s IS NOT NULL AND ended_at IS NOT NULL;
   ```

   (The `workout_planned_duration_live_only` CHECK makes this impossible; the query confirms the constraint is live.) No backfill, no `records:rebuild`.
4. Rollback: revert the code; the column stays (expand-only). **Then clear every stored plan** as soon as the revert is live:

   ```sql
   UPDATE "workout" SET planned_duration_s = NULL WHERE planned_duration_s IS NOT NULL;
   ```

   Old code's finish does not clear `planned_duration_s`, so finishing a live workout that still has a plan breaks `workout_planned_duration_live_only` (a `500`), and the one-active rule then leaves the lifter stuck on that workout until it is discarded. Clearing loses only the "took" of workouts still in progress (the lifter's finish then uses "now", as before Phase B). Re-run step 3's query afterwards (expected `0`).

### 0013 — routine one-off (Spec 09.3)

1. `OWNER_DATABASE_URL='<neon direct owner url>' pnpm run db:migrate:deploy` **before** merging 09.3; confirm with `OWNER_DATABASE_URL='<neon direct owner url>' pnpm run db:migrate:status` (the 2026-10-04 incident: do not assume). Old code never reads or writes `one_off_until`, so the migration safely precedes it.
2. Merge 09.3 (Render deploys the API; the static site redeploys in the same commit, so for a few minutes the new bundle's schemas require `oneOffUntil` and `routineIsOneOff`, which the old API does not send — accepted on staging, as in 0010 / 0011 / 0012).
3. Verify: `GET $BASE/v1/routines` shows `oneOffUntil: null` everywhere; `GET $BASE/v1/workouts/active` (or any workout) shows `routineIsOneOff: false`; `POST $BASE/v1/routines/{id}/keep` on an ordinary routine answers `204`. Consistency query — expected `0`:

   ```sql
   SELECT count(*) FROM "routine" WHERE one_off_until IS NOT NULL AND one_off_until <= created_at;
   ```

   (The CHECK makes this impossible; the query confirms the constraint is live.) No backfill, no `records:rebuild`.
4. Spec 10.5 (the UI) may merge only after step 3 is clean, and after Spec 10.4.
5. Rollback: revert the code; the column and CHECK stay, inert (one-offs become ordinary routines: never swept, never removed by a finish). If 10.5 is merged, revert it first. **Before reverting 10.5, convert every one-off**, so none keeps removing itself on finish with no tag and no Finish-dialog line:

   ```sql
   UPDATE "routine" SET one_off_until = NULL, updated_at = now() WHERE one_off_until IS NOT NULL;
   ```

   Then revert 10.5, then 09.3 if needed.

### 0014 — workout section origin (Spec 09.4)

1. `OWNER_DATABASE_URL='<neon direct owner url>' pnpm run db:migrate:deploy` **before** merging 09.4; confirm with `OWNER_DATABASE_URL='<neon direct owner url>' pnpm run db:migrate:status` (do not assume). Old code never reads or writes `added_in_workout`, so the migration safely precedes it.
2. Merge 09.4 (Render deploys the API; the static site redeploys in the same commit, so for a few minutes the new bundle's schemas require `addedInWorkout` on every section, which the old API does not send — the session and History screens would fail to parse; accepted on staging, as in 0010 / 0011 / 0012 / 0013).
3. Verify: `GET $BASE/v1/workouts/{id}` shows `addedInWorkout: false` on every section; `POST $BASE/v1/workouts/{id}/sections` on a scratch workout answers `201`; a `PATCH $BASE/v1/workout-exercises/{id}` with `sectionId` moves the exercise; `DELETE $BASE/v1/workout-sections/{id}` answers `204`. Consistency queries — expected `0` each (run the first immediately after deploy, before any test write):

   ```sql
   SELECT count(*) FROM workout_section WHERE added_in_workout;
   SELECT count(*) FROM (SELECT workout_id FROM workout_section GROUP BY workout_id HAVING max(position) + 1 <> count(*)) t;
   ```

   No backfill, no `records:rebuild`.
4. Spec 10.6 (the UI) may merge only after step 3 is clean.
5. Rollback: revert the code commit; the column stays, inert. Old code ignores it: sections added in workouts remain (ordinary rows; the old UI draws them as sections and cannot edit them). If 10.6 is merged, revert it first. Nothing to convert: no data is hidden by a rollback.

### 0015 — new exercise modalities (Spec 05.3)

1. Before merging 05.3 Phase A, read-only checks on the target database (Neon **direct** host):

   ```sql
   SELECT count(*) FROM set_entry WHERE distance IS NOT NULL AND distance_unit IS NULL;  -- expect 0
   SELECT md5(string_agg(id::text || coalesce(distance_m::text,''), ',' ORDER BY id)) FROM set_entry;  -- note the hash
   ```

   A non-zero first count is a row whose `distance_m` would change from miles to NULL (D18): stop and fix it by hand first. No CHECK forbids such a row; only the API's unit-pairing rule (Spec 05.1 AC20) keeps it from being written, so expect 0.
2. `OWNER_DATABASE_URL='<neon direct owner url>' pnpm run db:migrate:deploy`, then `db:migrate:status` (do not assume) and `\d set_entry` (a `calories smallint` column; `distance_m` still `numeric(9,3)` generated). Re-run the `md5` query: the hash must be unchanged. The `distance_m` rebuild briefly takes `ACCESS EXCLUSIVE` on `set_entry`; the old API's statements wait, then succeed (the column keeps its name and type). Expand-only, so the running API is unaffected.
3. Merge Phase A (Render deploys; the static site redeploys in the same commit, so for a few minutes the new bundle requires `calories` on every set, which the old API does not send — accepted on staging, as in 0010–0014). Run the staging API smoke. No UI offers a new type yet.
4. Production (Spec 15): `deploy-prod` never migrates. Apply `0015` by hand the same way before approving the release.
5. After 05.3 **Phase B** is deployed (no migration), run `OWNER_DATABASE_URL='<neon direct owner url>' pnpm --filter @sin/api run records:rebuild` (B5a) so earlier calories, weight + distance and weight + duration sets get their records. Check `GET /v1/personal-records` for the test user: the legacy records are unchanged, and only new-type records are added. The rebuild is idempotent, so a second run changes nothing. On production it is not required until new-type data exists there (Spec 05.3 D17); running it anyway is harmless.
6. Rollback: revert the code; `0015` stays (harmless to old code). Caveat: old code's `z.enum` rejects a new modality, record type or `ft` unit in a response. Before a rollback with such rows: `DELETE FROM personal_record WHERE record_type IN ('max_calories','max_distance','max_duration');`, move new-type exercises (and their snapshots) back to a legacy type by hand, and as a last resort convert feet (`UPDATE set_entry SET distance = round(distance_m, 3), distance_unit = 'm' WHERE distance_unit = 'ft';`, which loses the typed unit). Until Spec 18.1 ships, only a deliberate API call creates such rows.

### 0016 — Hevy integration (Spec 19.0)

1. Before merging 19.0 Phase B: `OWNER_DATABASE_URL='<neon direct owner url>' pnpm run db:migrate:status`, then `db:migrate:deploy`. It adds four empty tables (`hevy_exercise_pair`, `hevy_section_rule`, `hevy_link`, `hevy_account`) and widens `workout_source_check` to `('manual', 'hevy')`; there is no data statement. Check `db:migrate:status` again (do not assume) and `\d hevy_link`. Expand-only, so the running API is unaffected.
2. Merge Phase B (Render deploys). Phase A (#189, the `"hevy"` source value in every bundle) is already live, so the rollout order of AC39 holds.
3. Turn the feature on for Carol only: read her user id from `GET /v1/me`, then set `HEVY_ENABLED_USER_IDS` to it in the Render dashboard (`api-shared` env group). Not in `render.yaml`. Until it is set, every Hevy route answers `404`.
4. Staging smoke (§11): `GET /v1/hevy/status` is `200` for Carol and `404` for the e2e test user; `PUT /v1/hevy/mapping` with one pair, then `GET` it back (an `ETag`; the same request with `If-None-Match` is `304`); `POST` then `DELETE /v1/workouts/{id}/hevy-link` on one of her finished workouts.
5. Production (Spec 15): `deploy-prod` never migrates. Apply `0016` by hand the same way before approving the release, then set `hevy_enabled_user_ids` in Terraform by hand (Part F) after her first production sign-in; it is not in `infra/prod.tfvars`.
6. Rollback: revert the code; the tables stay, unused. Once Spec 19.1 has written rows with `source = 'hevy'`, the widened CHECK cannot be narrowed back without deleting them. No `records:rebuild` (nothing here writes a set).

### 0017 — Hevy link claim fingerprint (Spec 19.0 D29, minors 139 / 144)

1. **Before merging** the owner-calls branch (merging auto-deploys staging, and the new code reads `hevy_link.claim_fingerprint` on every link read, begin and complete — without the column each answers `500`): `OWNER_DATABASE_URL='<neon direct owner url>' pnpm run db:migrate:status`, then `db:migrate:deploy`. It adds one nullable column, no data statement. Check `db:migrate:status` again (do not assume) and `\d hevy_link` (a `claim_fingerprint text` column). Expand-only, so the running API is unaffected.
2. Merge (Render deploys). A claim taken by the old code just before has no stored fingerprint and completes as before.
3. Verify on one of Carol's finished workouts: `POST $BASE/v1/workouts/{id}/hevy-link` answers a `fingerprint`; `SELECT claim_fingerprint FROM hevy_link WHERE workout_id = '<id>'` equals it; then `DELETE` the same URL (release) and the column reads `NULL`. No backfill, no `records:rebuild`.
4. Production (Spec 15): `deploy-prod` never migrates. Apply `0017` by hand the same way before approving the release.
5. Rollback: revert the code; the column stays, unused by old code. Before rolling forward again, clear what old code may have left behind: `UPDATE hevy_link SET claim_fingerprint = NULL WHERE claim_fingerprint IS NOT NULL;` (old code takes and replaces claims without touching it, so a leftover value could refuse a later complete).

### 0018 — Timed sections (Spec 09.5)

1. **Before merging** Phase A (merging auto-deploys staging, and the new code selects the `timer_*` / `result_*` columns and `workout_section_round` on every routine and workout read — without them each answers `500`): `OWNER_DATABASE_URL='<neon direct owner url>' pnpm run db:migrate:status`, then `db:migrate:deploy`. It adds nullable plan and result columns on `routine_section` / `workout_section`, one `result_capped BOOLEAN NOT NULL DEFAULT false` (metadata-only), three CHECKs over small tables and the new `workout_section_round` table; no data statement. Check `db:migrate:status` again (do not assume) and `\d workout_section_round`. Expand-only, so the running API is unaffected.
2. Merge (Render deploys). The web bundle that ships with it parses `timer` on routine sections and `timer` / `result` / `roundTimes` on workout sections as required, so the Routines and session screens fail to parse for the minutes until the API is live (accepted on staging, as for 09.1 / 09.2 / 09.4).
3. Verify: a routine read (`GET $BASE/v1/routines`) shows `"timer": null` on every section; `GET $BASE/v1/workouts/{id}` on a sectioned workout shows `"timer": null, "result": null, "roundTimes": []` on each section. Both consistency queries return `0`:
   - `SELECT count(*) FROM workout_section WHERE timer_format IS NOT NULL;` (immediately after the deploy, before any test write);
   - `SELECT count(*) FROM workout_section_round r JOIN workout_section s ON s.id = r.workout_section_id WHERE s.timer_format IS NULL;`
   No backfill, no `records:rebuild`. (Phase B adds the write checks of spec §11 step 4.)
4. Production (Spec 15): `deploy-prod` never migrates. Apply `0018` by hand the same way before approving the release.
5. Rollback: revert the code; the columns and table stay, inert, and old code ignores them (timed sections read as ordinary sections). If Spec 10.7 is merged, revert it first. A routine `PUT` from old code writes sections without a timer, which clears a plan: that matters only after timers were set.
6. **Phase B (no migration, Spec 09.5 §11 step 4).** After it deploys, on a scratch workout on staging, with a **user** access token for the test user, as in [B3.6](#b36-get-a-user-access-token-auth0-cli) (not `smoke.ts`'s M2M token). `TOKEN='<access_token>' bash docs/runbooks/scripts/check-0018-phase-b.sh` runs 6.1–6.4 end to end (it creates the scratch workout, prints one `ok` / `FAIL` line per check, deletes the workout, and prints 6.5's SQL):
   1. `PATCH $BASE/v1/workout-sections/{id}` with `{"timer":{"format":"amrap","capSeconds":720}}` → `200`, the section carries the timer;
   2. `PUT …/round-times/1` `{"seconds":250}` and `PUT …/result` `{"rounds":5,"reps":7}` → `200` each; `GET $BASE/v1/workouts/{id}` shows them;
   3. `PATCH` `{"timer":{"format":"time_cap","capSeconds":900}}` → `409 section-result-exists`; the same with `"discardResult":true` → `200`, `result: null`, `roundTimes: []`;
   4. `PUT …/round-times/1` `{"seconds":100}`, then `DELETE …/round-times/1` → `204` (and `204` again);
   5. `SELECT count(*) FROM workout_section_round r JOIN workout_section s ON s.id = r.workout_section_id WHERE s.timer_format IS NULL;` → `0`.

   Discard the scratch workout afterwards. The History screen's parse of the new required `timedSections` fails for the deploy minutes (accepted on staging, as for 09.1 / 09.2 / 09.4).

### 0019 — Owner column on the child tables (Spec 21.1 Phase A, 2026-11-07)

1. **Before merging** Phase A. Merging auto-deploys staging, and the new code's ownership predicates (`repositories/ownership.ts`) and three detail / History loaders read `user_id` on the child tables, so without the column every set edit, workout detail and History page answers `500`. Spec 21.1 §6.9 S1 was corrected to this order.
   - Count first: `SELECT count(*) FROM set_entry;`. Over about 500,000 rows, stop: split the backfill by id range by hand (spec §4.2). Not expected on staging (thousands of rows).
   - Pick a quiet minute (no workout in progress). `migrate deploy` runs the file as one transaction: it first locks the ten tables (`routine`, `workout` and their children) in `ACCESS EXCLUSIVE` mode and holds them until it commits. The backfill rewrites every child row once, so reads and writes on those tables wait a few seconds at staging's size, then go through. A request that arrives exactly while the locks are being taken can deadlock with it; Postgres then fails one side (that request answers `500`, or the migration fails).
   - If the migration fails, for that reason or because it couldn't get the locks within 5 seconds (`lock_timeout`), it changes nothing, but Prisma records the attempt as failed and refuses later deploys (`P3009`). Clear that with `OWNER_DATABASE_URL='<neon direct owner url>' pnpm --filter @sin/api exec node scripts/owner-env.mjs prisma migrate resolve --rolled-back 0019_child_table_owner`, then deploy again.
2. `OWNER_DATABASE_URL='<neon direct owner url>' pnpm run db:migrate:status`, then `db:migrate:deploy`, then `db:migrate:status` again (do not assume). It adds `user_id` to `workout_exercise`, `workout_section`, `set_entry`, `workout_planned_set`, `workout_section_round`, `routine_item`, `routine_section` and `routine_item_set`; a `BEFORE INSERT` fill trigger on each; the backfill; `(id, user_id)` keys on five parents; composite foreign keys in place of the eight single-column ones; and `NOT NULL`. `\d set_entry` shows `user_id uuid not null`, the trigger `set_entry_fill_user` and the key `set_entry_workout_exercise_owner_fkey`. Expand-only: the running API never names the column, and the trigger fills it on every insert.
3. The consistency query (spec AC1). Every row must be `0`:

   ```sql
   SELECT 'workout_exercise' AS t, count(*)::int AS n FROM "workout_exercise" c JOIN "workout" p ON p.id = c.workout_id WHERE c.user_id IS DISTINCT FROM p.user_id
   UNION ALL SELECT 'workout_section' AS t, count(*)::int AS n FROM "workout_section" c JOIN "workout" p ON p.id = c.workout_id WHERE c.user_id IS DISTINCT FROM p.user_id
   UNION ALL SELECT 'set_entry' AS t, count(*)::int AS n FROM "set_entry" c JOIN "workout_exercise" p ON p.id = c.workout_exercise_id WHERE c.user_id IS DISTINCT FROM p.user_id
   UNION ALL SELECT 'workout_planned_set' AS t, count(*)::int AS n FROM "workout_planned_set" c JOIN "workout_exercise" p ON p.id = c.workout_exercise_id WHERE c.user_id IS DISTINCT FROM p.user_id
   UNION ALL SELECT 'workout_section_round' AS t, count(*)::int AS n FROM "workout_section_round" c JOIN "workout_section" p ON p.id = c.workout_section_id WHERE c.user_id IS DISTINCT FROM p.user_id
   UNION ALL SELECT 'routine_item' AS t, count(*)::int AS n FROM "routine_item" c JOIN "routine" p ON p.id = c.routine_id WHERE c.user_id IS DISTINCT FROM p.user_id
   UNION ALL SELECT 'routine_section' AS t, count(*)::int AS n FROM "routine_section" c JOIN "routine" p ON p.id = c.routine_id WHERE c.user_id IS DISTINCT FROM p.user_id
   UNION ALL SELECT 'routine_item_set' AS t, count(*)::int AS n FROM "routine_item_set" c JOIN "routine_item" p ON p.id = c.routine_item_id WHERE c.user_id IS DISTINCT FROM p.user_id;
   ```

4. Merge Phase A (Render deploys). Run the staging API smoke, then open a finished workout and History on a phone: both should show your own data as before.
5. Production (Spec 15): `deploy-prod` never migrates. Apply `0019` by hand the same way before approving the release (production is empty, so the backfill does nothing).
6. Rollback: revert the code. The columns, triggers and keys stay, and old code runs on them unchanged (AC5: the whole suite passed on the migrated schema before the Phase A code existed). Nothing to undo in the data.

### RLS rollout — the restricted login, then RLS on (Spec 21.1 §6.9, steps S3–S8)

**Do S3–S5 before merging Phase C.** Render auto-deploys on merge, and the new code's boot check refuses the owner
login, so staging's `DATABASE_URL` must already be the `sin_app` URL when that code arrives. RLS stays off through S6:
the policies from `0020` do nothing until `0021`, which S7 applies **after** merging Phase D.

**S3 — apply `0020`, from the Phase C branch.** Pick a quiet minute: the file locks all 19 tables for the moment it runs.
RLS stays off, so afterward the running API (still on the owner login) behaves as before.

```bash
export OWNER_DATABASE_URL='<the owner string, the direct host (no `-pooler` in its name), ending &sslaccept=strict>'
pnpm run db:migrate:status    # expect: only 0020 pending
pnpm run db:migrate:deploy
pnpm run db:migrate:status    # expect: up to date
```

If it fails, for a lock conflict or its 5-second `lock_timeout`, it changed nothing, but Prisma records the failure and
blocks later deploys until you clear it, then retry:

```bash
pnpm --filter @sin/api exec node scripts/owner-env.mjs prisma migrate resolve --rolled-back 0020_app_role_and_policies
```

**S4 — give `sin_app` its login.** Never create or edit this role in the Neon Console: Console roles are members of
`neon_superuser`, which bypasses row-level security. Use a hex password, so it needs no escaping in a URL, and keep it in
your password manager. A tunnel or proxy on `localhost` to any other database counts as remote here: the command can't
tell, so use a generated password there too.

```bash
export APP_ROLE_PASSWORD="$(openssl rand -hex 24)"
pnpm --filter @sin/api run db:app-role
```

(With neither variable set in a terminal, it asks for the password instead, with echo off.)

Expect exit 0 and `sin_app: login yes, superuser no, bypassrls no, createrole no, createdb no` then `memberOf: none`.
To check by hand in the Neon SQL editor:

```sql
SELECT rolname, rolcanlogin, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = 'sin_app';
SELECT g.rolname FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid WHERE m.member = 'sin_app'::regrole;  -- no rows
```

Filter on `member`: Postgres 16 also records the owner as holding `sin_app` `WITH ADMIN OPTION` (it created the role).
That row has `sin_app` as the *granted* role, is harmless, and must not be revoked.

Build the `sin_app` URL from the owner string: same direct host and database, user `sin_app`, your password,
`?sslmode=require&sslaccept=strict`.

**S5 — switch staging to `sin_app`.** Render dashboard → the API service → **Environment** → set `DATABASE_URL` to the
`sin_app` URL. This redeploys the **Phase B** code, and real traffic now tests the grants. Re-run the post-deploy smoke
(Actions → the latest `main` run → re-run `post-deploy smoke (staging)`) and open the app on a phone. A missing grant
answers `500` and logs SQLSTATE `42501`. **If red: put the owner URL back in Render**, and diagnose.

**S6 — merge Phase C.** First confirm `OWNER_DATABASE_URL` is **not** set in Render: the API refuses to start with it.
After the deploy, the log has a `db_login_checked` line with `"superuser":false`; the smoke goes green. A refused boot
ends with one line naming the reason (a rejected or unreachable database also shows masked `prisma_error` log lines above it). **If red: Render → Manual Deploy → the previous commit.** Putting the owner URL back
does not help here, because the Phase C code refuses it; the Phase B code runs on either login.

```bash
unset OWNER_DATABASE_URL APP_ROLE_PASSWORD
```

**S7 — merge Phase D, then switch RLS on.** Render deploys the Phase D code first. Until `0021` runs, its boot log has an
`rls_disabled` warning naming all 19 tables, which is expected. Then, in a quiet minute (the file locks all 19 tables for
the moment it runs), from an up-to-date `main`:

```bash
export OWNER_DATABASE_URL='<the owner string, the direct host (no `-pooler` in its name), ending &sslaccept=strict>'
pnpm run db:migrate:status    # expect: only 0021 pending
pnpm run db:migrate:deploy
pnpm --filter @sin/api run db:rls -- status    # expect: "target: … remote host ep-…" (this database's id), then 19 lines ending "on", no WARNING
```

RLS applies from that moment, with no restart. If `migrate deploy` fails, for a lock conflict or its 5-second
`lock_timeout`, it changed nothing, but Prisma blocks later deploys until you clear the failure, then retry:

```bash
pnpm --filter @sin/api exec node scripts/owner-env.mjs prisma migrate resolve --rolled-back 0021_enable_row_level_security
```

Then re-run the post-deploy smoke (Actions → the latest `main` run → re-run `post-deploy smoke (staging)`) and open the
app on a phone. Missing data looks like an empty list, not an error, so look at real screens:

- History and a routine show your own data.
- Saving a routine under a name you already use says the name is taken.
- Starting a workout while one is in progress takes you back to it.

**If anything is red, empty or wrong**, with `OWNER_DATABASE_URL` still set:

```bash
pnpm --filter @sin/api run db:rls -- disable    # instant; the API stays on sin_app and keeps serving
```

then diagnose. `db:rls -- enable` switches it back on. `migrate deploy` will not re-run `0021`, so a table left off stays
off: every boot logs `rls_disabled` until you enable it, and `db:rls -- status` prints a `WARNING` line.

**S8 — the speed gate (AC38).** A Spec 16 gym run on staging, compared with the S0 baseline: set-save p95 under 2,000 ms at
150 lifters, and N drops by no more than one step. Both runs and their order are in `docs/runbooks/load-testing.md` ("The
21.1 speed gate"). S0 is taken with the kill switch on the same code (owner, 2026-11-14): `db:rls -- disable`, a
full-ladder gym run, then `db:rls -- enable`, with `OWNER_DATABASE_URL` set only around each `db:rls` command and unset
during the run. Then the S8 run, with RLS on. The fallback, for a baseline that also leaves out the scoped handle's
extra statements, is to redeploy the pre-21.1 commit with the owner URL, as spec §6.9 S0 says. **A failed gate blocks
production's first real user. It doesn't block anything on staging.** The first fixes to try
are in spec §6.11: the Neon region nearest Cloud Run, then folding the `resolveUser` lookup into one call; each is its own
reviewed change.

```bash
unset OWNER_DATABASE_URL
```

**Rollback, by step.** Whenever you roll back, record it in the table below.

**Export the owner URL first, and read the first line of the output.** The S7 block above ends with `unset`, and `db:rls` won't
run without the variable: unlike the other maintenance commands, it never reads `apps/api/.env.owner`. The first line says what
it acted on. It ends `remote host ep-…`, the start of the host in the URL you exported. Staging and production can look the same
on that line apart from this id, so check that it's the database you mean:

```bash
export OWNER_DATABASE_URL='<the owner string, ending &sslaccept=strict>'
```

| You are at | Do this |
|---|---|
| S3–S5 failing | Put the owner URL back in Render. |
| S6 failing | Render → Manual Deploy → the previous commit. The Phase C code refuses the owner URL; the Phase B code runs on either login. |
| S7 or S8 failing | `db:rls -- disable`, then diagnose. |
| All the way back from S7 | `db:rls -- disable`. Then Render → Manual Deploy → a Phase B commit, still on `sin_app`, which that code runs on. Only then, if you want it, set `DATABASE_URL` to the owner URL: saving it redeploys, and Phase C or later code refuses that login. Every migration is backward-compatible. |

**The trap: never deploy a commit from before Phase D while RLS is on, not even the previous one.** Run `db:rls -- disable`
first. Render's Manual Deploy will offer those commits, and each breaks differently with RLS on:

- **Phase C code** sets the user, but it reads text that Postgres leaves out under RLS. A second `POST /v1/workouts` and a
  duplicate routine name answer `500` instead of `409`, and a Hevy import can report `already_imported` and skip a workout
  it should have created.
- **Code from before Phase B** sets no user, so it sees nothing: every lifter's data looks gone.

Never run `migrate dev` or `migrate resolve` on Neon to "undo" `0021`; undoing RLS is the command above, not a migration.

**Outcomes.** Fill in one row per step as you go (AC40).

| Step | Date | Commit | Smoke | Notes |
|---|---|---|---|---|
| S3–S6 | 2026-11-08 | `e0b4c4e0` | green | Staging on `sin_app`, confirmed in `pg_stat_activity`; phone check green |
| S7 | | | | |
| S8 | | | | |

### 0022 — most reps at a weight (Spec 07.5 Phase B)

**Gate (07.5 AC5, D10):** Phase A (#354) is live on staging, Carol's phone has reloaded onto it (the page's
`<meta name="sin-commit">` is #354's merge commit or later), and Spec 21.1's staging load run S8 has run. The Phase B
PR states all three. Phase A's web drops a record type it doesn't know, so an old tab survives the new value.

1. **Before merging** Phase B (merging auto-deploys staging, and the new recompute writes `at_weight_kg`, which needs
   the column and the widened CHECKs): `OWNER_DATABASE_URL='<neon direct owner url>' pnpm run db:migrate:status`, then
   `db:migrate:deploy`. It adds `personal_record.at_weight_kg numeric(7,3)` (nullable), rewrites the record-type and
   type↔unit CHECKs with `max_reps_at_weight`, adds `personal_record_at_weight_check`, creates
   `personal_record_user_exercise_type_weight_key` (`NULLS NOT DISTINCT`) and then drops the old
   `personal_record_user_exercise_type_key`. No data statement. Check `db:migrate:status` again (do not assume) and
   `\d personal_record`. Expand-only: the running API's statements (delete by root, then the seven-type insert) never
   name the index, so they keep working (07.5 AC15).
2. Merge Phase B (Render deploys the API; the static site redeploys in the same commit, so for a few minutes the new
   bundle's schemas require `atWeightKg`, which the old API does not send: records reads and a finish's `newRecords`
   fail to parse until the API is live — accepted on staging, as in 0011–0013; on production `deploy-prod` releases
   the API first). Run the staging API smoke.
3. **Then run `records:rebuild` (B5a)** with the same owner URL, so earlier sets get their `max_reps_at_weight` rows:
   `OWNER_DATABASE_URL='<neon direct owner url>' pnpm --filter @sin/api run records:rebuild`. Spot check
   `GET /v1/personal-records?exerciseId=<a lift with sets of 6+ reps>` for Carol: one `max_reps_at_weight` row per
   weight she reached 6+ reps at, each with `atWeightKg`; the seven older types unchanged. Idempotent.
4. Production (Spec 15): `deploy-prod` never migrates. Apply `0022` by hand the same way before approving the release,
   then run `records:rebuild` against production after the release.
5. **Rollback:** revert the code, **then run `records:rebuild` at once** (the old code deletes by root and writes only
   the seven older types, so it removes every `max_reps_at_weight` row, 07.5 AC32). Until it runs, the reverted API
   can't validate those rows against its own response schema (the older `z.enum`), so any `GET /v1/personal-records`
   that would include one answers `500` (the Records list, an exercise page with such rows, `?workoutId=` for an older
   workout); a finish is unaffected, since the old recompute replaces the root's rows. The column, CHECKs and index
   stay (harmless to old code). Never `migrate dev` or `migrate resolve` on Neon to undo `0022`.

### B6. Verify DB TLS validation (by hand, after B4) — issue #8

`sslmode=require` alone encrypts the link but, in Prisma's engine, does **not**
check the server's certificate (its `sslaccept` default is `accept_invalid_certs`).
`sslaccept=strict` turns on chain + hostname verification against the OS trust
store. Neon's certificates chain to ISRG Root X1 (Let's Encrypt), which is in
every mainstream root store, so no CA bundle is needed — but prove it before
relying on it, and re-run this whenever the DB host or the image's base changes
(e.g. the Spec 15 RDS move, where `sslcert=<AWS bundle>` becomes necessary).

**Run a–c before merging any change that touches the DB URL, the Prisma
version, or the image base** — merging to `main` auto-deploys staging, and the
app backfills `sslaccept=strict` on boot, so a validation failure shows up as a
`503` from `/readyz` and a red post-deploy smoke *after* the deploy. Building
the image from the branch (step c) is what proves it ahead of time.

This check reads `DATABASE_URL` itself, and any login will do for its `SELECT 1`, so
export Render's value for this section (with `&sslaccept=strict` already on it, per
B1). Since S5 that value is the `sin_app` URL, so this also proves that login's URL. Repeat
step b with the owner string, because the maintenance commands connect with it. `HOST` is the
Neon direct host:

```bash
export DATABASE_URL='<the value from Render>'
HOST=$(node -e 'console.log(new URL(process.env.DATABASE_URL).hostname)')
```

**a. Neon's chain is publicly trusted** — independent of Prisma, OpenSSL doing a
Postgres STARTTLS and verifying chain *and* hostname. Needs OpenSSL ≥ 1.1.1 for
`-starttls postgres` / `-verify_hostname` (macOS ships LibreSSL — use Homebrew's
`openssl`):

```bash
openssl s_client -starttls postgres -connect "$HOST:5432" -servername "$HOST" \
  -verify_return_error -verify_hostname "$HOST" </dev/null 2>&1 | grep -E "Verify return code|issuer="
```

Expect `Verify return code: 0 (ok)` and an issuer chaining to `ISRG Root X1`.
Anything else means strict mode will fail — stop and investigate.

**b. Strict validation through Prisma, from your machine:**

```bash
echo 'SELECT 1' | pnpm --filter @sin/api exec prisma db execute --stdin --schema prisma/schema.prisma
```

The CLI reads `DATABASE_URL` from the environment via the schema's
`env("DATABASE_URL")` — deliberately not `--url`, which would put the password
on the process argv (visible to other local users via `ps`). Expect
`Script executed successfully.` (If your stored URL doesn't yet carry
`sslaccept=strict`, re-export it with `&sslaccept=strict` appended first.)

**c. Strict validation from inside the production image** — the check that
matters: Render runs the Debian image with its own `ca-certificates`, not your
laptop's trust store.

```bash
docker build -t si-api-tls-check .
echo 'SELECT 1' | docker run --rm -i -w /app/apps/api -e DATABASE_URL si-api-tls-check \
  node_modules/.bin/prisma db execute --stdin --schema prisma/schema.prisma
docker rmi si-api-tls-check
```

(`-e DATABASE_URL` with no value forwards your exported variable into the
container's environment; again nothing on argv.) Expect
`Script executed successfully.` again.

**d. Negative control** — proves strict is *validating*, not silently ignored.
Connect to the same endpoint by IP: Neon's certificate has no IP SAN, so hostname
verification must reject it.

```bash
export IP=$(dig +short A "$HOST" | grep -E '^[0-9.]+$' | head -1)
echo 'SELECT 1' | DATABASE_URL="$(node -e 'const u=new URL(process.env.DATABASE_URL);u.hostname=process.env.IP;u.searchParams.set("sslaccept","strict");console.log(u.href)')" \
  pnpm --filter @sin/api exec prisma db execute --stdin --schema prisma/schema.prisma
```

(`export` matters: the inline `node -e` reads `IP` from the environment. The
rewritten URL is passed as an env var, not `--url`, so it never lands on argv.)

Expect **a TLS / certificate / hostname verification error** (`P1011`,
"certificate", "hostname") — that is the only conclusive pass. Read anything
else as a failure of the check:
- **"Endpoint ID is not specified"** means Neon answered at the Postgres
  protocol level — which it can only do *after* a completed TLS handshake. With
  strict validation the handshake against a bare IP (no IP SAN on Neon's cert)
  must fail first, so this error means TLS succeeded without validation.
  **Strict is not working: stop, do not deploy.**
- **success** — same conclusion, stop.
- a DNS / `undefined` host error means `IP` was empty — check the `export` line.

Finally, drop the Neon string from your shell:

```bash
unset DATABASE_URL HOST IP
```

---

## Part C — GitHub Actions secrets & vars

Repo → **Settings** (top nav of the repo, not your profile) → **Secrets and
variables → Actions**. Two tabs: **Secrets** and **Variables**. Add each row
below to the tab named in its Type column with **New repository secret** /
**New repository variable**:

| Name | Type | Value |
|---|---|---|
| `STAGING_BASE_URL` | **Variable** | your `si-api` URL from Render (Part B), e.g. `https://si-api.onrender.com` — **no trailing slash** |
| `AUTH0_STAGING_TOKEN_URL` | **Variable** | `https://<tenant>.us.auth0.com/oauth/token` — your tenant |
| `AUTH0_STAGING_M2M_CLIENT_ID` | **Secret** | Client ID from A2 |
| `AUTH0_STAGING_M2M_CLIENT_SECRET` | **Secret** | Client Secret from A2 |
| `E2E_AUTH0_USERNAME` | **Secret** | the browser-smoke test user's email — see [`m1-browser-smoke.md`](m1-browser-smoke.md) |
| `E2E_AUTH0_PASSWORD` | **Secret** | that user's password — same runbook |
| `STAGING_WEB_BASE_URL` | Variable (optional) | overrides `https://si-web-staging.onrender.com` for the web smoke and the browser smoke |

The `smoke` job in [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml)
maps these onto the env vars `scripts/smoke.ts` expects (`SMOKE_BASE_URL`,
`AUTH0_TOKEN_URL`, …). `AUTH0_M2M_AUDIENCE` is already a literal in the workflow
(`https://api.strengthinnumbers.app`) — don't add it.

> The `si-api` URL doesn't exist until B2 finishes provisioning. Do Part B, grab
> the URL from the service's page header (`https://si-api-xxxx.onrender.com` on
> the free plan), then come back and add these.

---

## Part D — Deploy and verify

### D1. Trigger

Push to `main` (or hit **Manual Deploy → Deploy latest commit** on the Render
service). On a push to `main`:

1. CI `check` / `unit` / `api-coverage` / `web` / `web-coverage` / `web-build` / `integration` / `docker` jobs run.
2. Render builds the image, starts the service, gates the rollout on
   `GET /healthz` → 200. **Migrations are not run here** — you applied `0001` by
   hand in B4. (On a later spec that adds a migration, run B4's command **before
   you merge**: a merge to `main` auto-deploys the code, and if that code reads a
   column the migration adds — as Spec 03.3's `change_xid` catalog read does —
   it will `500` until the migration lands. Additive migrations are safe for the
   still-running old image, so migrating first costs nothing.)
3. CI `smoke` job (`if: github.ref == 'refs/heads/main'`, `needs: [check,
   unit, api-coverage, web, web-coverage, web-build, integration, docker]`) runs `scripts/smoke.ts` against `STAGING_BASE_URL`.
   First run may sit in the `/healthz` poll for ~1 min while the free web
   instance cold-starts — expected.

### D2. What the smoke asserts (`scripts/smoke.ts`)

| Step | Expect |
|---|---|
| poll `GET /healthz` (≤ 30 × 10 s) | `200` — waits out the Render deploy |
| `GET /readyz` | `200` — **this is how `/readyz` deploy-gates on DB reachability** (Render only checks `/healthz`) |
| `client_credentials` grant at `AUTH0_TOKEN_URL` | `200` with `access_token` |
| `GET /v1/_authcheck` with that token | `200`, `aud` includes `https://api.strengthinnumbers.app` |
| `GET /v1/me` with that token | `401`, problem `type` ends `/invalid-token` (no `email` claim on an M2M token) |

Any deviation exits non-zero and fails the pipeline.

A red smoke after RLS rollout S5–S7: **read the boot line first.** `db_login_checked` means the login passed;
`Refusing to start` names what's wrong with it. An `rls_disabled` warning means RLS was off **when that boot ran**; a line from before S7 stays in the log, so `db:rls -- status` is what says whether it's off now.

### D3. Timing seam

The `smoke` job and Render's deploy race, so `smoke.ts` polls `/healthz` with
retries rather than assuming the pushed SHA is already live. Fine for a solo
repo. A stricter version would call the Render API / a deploy hook to wait for
the specific deploy id.

### D4. Verify the live deploy by hand

Do this once after the first deploy (and any time the smoke fails and you want to
localise the problem). It's the same five assertions `scripts/smoke.ts` makes,
run manually.

**a. The deploy actually went live.** Render dashboard → `si-api` → **Events**
shows `Deploy live`; **Logs** shows `{"msg":"api_listening",...}` and **no**
`Fatal startup error`. If you see a Prisma `did not initialize` / `libssl` crash,
the built image predates the Dockerfile fixes (openssl + explicit
`prisma generate`) — **Manual Deploy → Deploy latest commit**.

**b. Liveness + readiness.** Set `BASE` to your service URL (no trailing slash):

```bash
BASE=https://si-api-xxxx.onrender.com

curl -s  $BASE/healthz          # {"status":"ok"}     — process is up
curl -s  $BASE/readyz           # {"status":"ready"}  — Prisma reached Neon over TLS
curl -si $BASE/v1/me | head -1  # HTTP/2 401          — unauthenticated request rejected
```

The first call can take 30–60 s while a cold free instance spins up. A `503` from
`/readyz` means the DB isn't reachable from the service — check `DATABASE_URL` on
the Render service (the Neon **direct** string, `?sslmode=require&sslaccept=strict`)
and that the Neon project isn't paused. A `503` that appeared right after adding
`sslaccept=strict` is a certificate/hostname rejection — re-run B6 and check the
service log for `P1011`.

**c. Real Auth0 token — the auth path.** Mirrors the smoke's token steps. Uses
the Test Application creds (A2) and your tenant (A1):

```bash
BASE=https://si-api-xxxx.onrender.com
TENANT=dev-gncuqvfir0wv0t4l          # your Auth0 tenant
CLIENT_ID=xxxxxxxx                   # A2 Test Application
CLIENT_SECRET=xxxxxxxx               # A2 Test Application

TOKEN=$(curl -s "https://$TENANT.us.auth0.com/oauth/token" \
  -H 'content-type: application/json' \
  -d "{\"grant_type\":\"client_credentials\",\"client_id\":\"$CLIENT_ID\",\"client_secret\":\"$CLIENT_SECRET\",\"audience\":\"https://api.strengthinnumbers.app\"}" \
  | sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p')

test -n "$TOKEN" && echo "got token"                                              # got token

curl -s -o /dev/null -w '%{http_code}\n' -H "authorization: Bearer $TOKEN" $BASE/v1/_authcheck   # 200
curl -s -w '\n%{http_code}\n'            -H "authorization: Bearer $TOKEN" $BASE/v1/me            # …/invalid-token then 401
```

- `/v1/_authcheck` → **200**: the token's `iss`/`aud` match the service config.
  A `401` here = `AUTH0_ISSUER`/`AUTH0_AUDIENCE` on the service don't match the
  tenant, or the Test App isn't authorised for the API.
- `/v1/me` → **401** with problem `type` ending `/invalid-token`: correct — an
  M2M token has no `email` claim (the A3 Action only runs on interactive logins).
  A `200` here means the A3 Action is attached to the wrong flow, or its
  namespace ≠ `AUTH0_CLAIM_NAMESPACE`.

Once b and c pass by hand, wiring Part C's GitHub secrets and pushing to `main`
should make the CI `smoke` job go green for the same reasons.

**d. Client IP behind Render + Cloudflare (Spec 05.2 §11).** The per-IP rate
limit keys on `clientAddress()` (`apps/api/src/plugins/rate-limit.ts`):
Cloudflare's `CF-Connecting-IP` when the socket is private/loopback (Render's own
infrastructure), else the socket. Check it after any deploy that touches it and
after any hosting change:

```bash
curl -s -H 'X-Forwarded-For: 203.0.113.9' -H 'CF-Connecting-IP: 203.0.113.10' $BASE/healthz   # {"status":"ok"}
```

In Render **Logs**, the matching `request completed` line's **`client_ip`** must
be **your real public IP**: not `203.0.113.9` or `203.0.113.10` (a forged header
was trusted), not a `10.x` / `100.64.x` / `127.x` address, and not a Cloudflare
address (every user would share one bucket). (Fastify's own `remoteAddress` on
the `incoming request` line is the socket — a proxy — by design; note what it
is.) A `trust_proxy_suspect` warning means the Cloudflare assumption broke; its
`reason` says how:

- `no-cf-connecting-ip` — Render stopped forwarding the header.
- `unknown-proxy` with a Cloudflare `socket` (e.g. `104.x` / `172.64–71.x`) —
  Render hands us the Cloudflare edge directly, so `client_ip` is the edge and
  users behind one edge share a bucket. That is safe (unspoofable) but coarse;
  deciding whether to trust that socket is a deliberate design change (Spec
  05.2 D12: Cloudflare's ranges also carry WARP/Worker end users), not a quick
  fix.

**On Cloud Run (production, `CLIENT_IP_SOURCE=cloud-run`)** the rule is different (the right-most
`X-Forwarded-For` entry behind a non-public socket; `CF-Connecting-IP` is never read): check it with
Part F11 instead.

*History:* the first check (2026-10-04) logged the Cloudflare edge `104.22.64.33`
— the original "private socket + one hop" `trustProxy` was a hop short, and
walking `X-Forwarded-For` through Cloudflare's ranges proved spoofable from
WARP/Workers. Fixed by keying on `CF-Connecting-IP` behind a private socket
only (Spec 05.2 D12).

---

## Account deletion requests (Spec 11)

An ongoing operator task, not a release step. `DELETE /v1/account` only marks an
account deleted; its data stays until you purge it, at least 30 days later.
Testers can now download their data and request deletion themselves in the app
(Profile → Your data / Delete account, Spec 12); the operator steps below are unchanged.

**Monthly, or when a tester asks:**

1. Export the direct-host `OWNER_DATABASE_URL` (same as B4).
2. Dry run — lists eligible accounts (user id, deleted date, workout and set counts; never email):
   `pnpm --filter @sin/api run account:purge`
3. If the list is right: `pnpm --filter @sin/api run account:purge --confirm`
4. The last line reads `purged N, skipped M, failed K`. Exit code 1 means something failed or a `--user` target was not purged — read the `account_purge_*` lines.

**Immediate erase** (a tester asks for it now, after deleting in the app):
`pnpm --filter @sin/api run account:purge --user <id> --skip-grace --confirm`.
A live (not deleted) account can never be purged by any flag.

**Restore a mistaken delete** (only before the purge — afterwards the data is gone):

```sql
UPDATE "user" SET deleted_at = NULL WHERE id = '<id>';
```

**Full erasure request:** the purge doesn't touch Auth0. Delete the user in the
Auth0 dashboard (User Management → Users) by hand. Database backups age out on
the host's retention window.

## Part F — Production on Google Cloud (Spec 15)

> **Two logins (Spec 21.1).** Production starts with row-level security on. The API holds only the restricted `sin_app`
> URL, in Secret Manager. The owner URL stays with you and in one GitHub secret, for migrations and maintenance (F6, F8).

Production is a separate Google Cloud project on the free tier: the API on **Cloud Run** (`si-api`,
`us-central1`, scale 0 → 1), the web app on **Firebase Hosting**, its own **Neon** project, and a
**$1 budget alert**. Staging stays on Render (Parts B–D). Everything below is done once, by hand, from your
Mac, in this order; after that a release is one approved click (F11). Nothing in Google Cloud exists until
you do F2–F5, and the CI `publish` job and `deploy-prod` skip or refuse until then.

### F1. Tools

- **gcloud CLI:** `brew install --cask google-cloud-sdk`, then `gcloud auth login` and
  `gcloud auth application-default login` (Terraform uses the second).
- **Terraform 1.17.0** — the exact version in `infra/versions.tf`. Download
  `terraform_1.17.0_darwin_arm64.zip` and `terraform_1.17.0_SHA256SUMS` from releases.hashicorp.com, check
  `grep darwin_arm64.zip terraform_1.17.0_SHA256SUMS | shasum -a 256 -c -`, unzip, and put it on your PATH.
- **firebase-tools** is a pinned dev dependency of `@sin/web`: always `pnpm --filter @sin/web exec firebase …`.

### F2. Project and billing (console or gcloud)

```bash
gcloud projects create <project-id>                       # e.g. sin-prod-<something unique>
gcloud billing accounts list                              # note the ACCOUNT_ID
gcloud billing projects link <project-id> --billing-account=<ACCOUNT_ID>
gcloud projects describe <project-id> --format='value(projectNumber)'   # the project number
```

### F3. Fill `infra/prod.tfvars` (a small PR) — the placeholders end here

Replace every `REPLACE_ME_*` in `infra/prod.tfvars`: `project_id`, `project_number`, `hosting_site_id` (the
web address becomes `https://<site id>.web.app`; the project id is a fine choice) and `billing_account_id`.
In the same PR, put the same values in `apps/web/firebase.json`: `hosting.site`, and the API origin in the
CSP's `connect-src` (`https://si-api-<project number>.us-central1.run.app`). `github_repository_id` is
already real (public; `gh api repos/<owner>/<repo> --jq .id`) — change it only if the repository is
transferred or re-created, or CI's Google sign-in is refused. Then:

```bash
pnpm --filter @sin/api exec tsx scripts/check-prod-ids.ts --strict   # must print "no placeholders"
node apps/web/scripts/assert-firebase-json.mjs                        # PASS
pnpm --filter @sin/api exec vitest run test/unit/prod-origins.test.ts
```

Merge it. `deploy-prod` refuses to run while any placeholder is left.

`sentry_api_dsn` in the same file is not a placeholder: it stays `""` (error tracking off) until you turn
production's on, by `docs/runbooks/error-tracking.md` §7 (Spec 13.1).

### F4. Terraform state bucket (by hand, once)

```bash
gcloud storage buckets create gs://<project-id>-tfstate --project=<project-id> --location=us-central1 \
  --uniform-bucket-level-access --public-access-prevention
gcloud storage buckets update gs://<project-id>-tfstate --versioning
```

### F5. First apply — in two steps

Cloud Run reads `DATABASE_URL` from the secret's latest version, so the secret needs a value before the
service is created; otherwise the first revision can't start and the apply fails.

```bash
terraform -chdir=infra init -backend-config="bucket=<project-id>-tfstate"
# 1. Only the (empty) secret container, and the APIs it needs:
terraform -chdir=infra apply -var-file=prod.tfvars -target=google_secret_manager_secret.database_url
# 2. Now do F6 steps 1–5 (the Neon project, its migrations and the sin_app secret version), then everything else:
terraform -chdir=infra apply -var-file=prod.tfvars
terraform -chdir=infra output
```

Check (AC5): `api_origin` is in `api_urls`, and `web_origin` is `https://<site id>.web.app`; both must equal
what `prod.tfvars` gives. Cloud Run starts on Google's sample image until the first `deploy-prod`.
Terraform never deploys an image after that (`ignore_changes`). **Never run `apply` from CI.**

### F6. Production database (Neon) and its secret — steps 1–5 happen inside F5

Production is empty, so it takes the end state in one pass (Spec 21.1 §6.9): row-level security is on from the first row.

1. **Create a new Neon free project** (the B1 steps, its own project, not staging's). **Choose the region nearest
   Cloud Run's `us-central1` (spec O1):** a bare statement now costs four round trips, so distance matters more here
   than on staging. Take the **direct** (not `-pooler`) connection string and append
   `sslmode=require&sslaccept=strict` (B1). This is the production **owner** URL.
2. **Apply the migrations** (`0001`–`0022`) with the owner URL:

```bash
export OWNER_DATABASE_URL='<prod owner url>'
pnpm run db:migrate:deploy
pnpm run db:migrate:status          # up to date
```

3. **Give `sin_app` its login, with a new random password.** Generate it in your password manager as hex, so it needs no
   escaping in a URL, and paste it at the silent prompt:

```bash
read -s APP_ROLE_PASSWORD && export APP_ROLE_PASSWORD
pnpm --filter @sin/api run db:app-role     # expect: superuser no, bypassrls no, createrole no, createdb no; memberOf: none
unset APP_ROLE_PASSWORD
```

4. **Check the switch and the flags:** `pnpm --filter @sin/api run db:rls -- status` prints `target: … remote host ep-…` with production's id, 19 lines
   ending `on` and no `WARNING`, and step 3 printed a clean role. Never create or edit `sin_app` in the Neon Console (RLS rollout, S4).
5. **Put the `sin_app` URL in Secret Manager**, never the owner's. It's the same direct host and database, user `sin_app`,
   your password, `?sslmode=require&sslaccept=strict`. From stdin, so it never lands in your shell history:

```bash
pbpaste | gcloud secrets versions add si-database-url --project=<project-id> --data-file=-
```

6. **Keep the owner URL only in the GitHub secret `DATABASE_URL_PROD` (F8) and your password manager.** It's never on
   Cloud Run: the API refuses to start with `OWNER_DATABASE_URL` in its environment.
7. **AC29 — seed the empty database** with the owner URL, then run B6 (certificate and hostname verification) against both
   production URLs. F5's Terraform steps sit between step 5 and this one, so export the URL again if this is a new shell:

```bash
export OWNER_DATABASE_URL='<prod owner url>'
pnpm --filter @sin/api run seed:catalog      # inserted > 0; again → unchanged
pnpm --filter @sin/api run records:rebuild   # a no-op on an empty database
unset OWNER_DATABASE_URL
```

**Done when:** the first `deploy-prod` revision boots, which proves the boot check passed on `sin_app`, **and** the AC38 speed
gate has passed on staging (RLS rollout, S8). Production's first real user waits for both.

### F7. Auth0 production applications (AC30)

In the existing tenant (D7):
- **SPA application** "Strength in Numbers (production)": allowed callback, logout and web-origin URLs =
  the `web_origin` output; refresh-token rotation as staging's SPA app.
- **M2M application** "si production smoke", authorized for the existing API
  (`https://api.strengthinnumbers.app`). Its secret goes only into the GitHub Environment (F8).

### F8. GitHub variables, Environment and secrets (spec §8)

**Repository variables** (Settings → Secrets and variables → Actions → Variables):

| Name | Value |
|---|---|
| `GCP_WIF_PROVIDER` | `terraform -chdir=infra output -raw wif_provider` |
| `GCP_PUBLISHER_SA` | `terraform -chdir=infra output -raw publisher_sa` |
| `GCP_PROJECT_ID` | the project id |
| `GCP_REGION` | `us-central1` |
| `AR_IMAGE` | `terraform -chdir=infra output -raw ar_repository` + `/api` |

**Environment `production`** (Settings → Environments → New environment): required reviewer = you;
deployment branches = `main` only. Its variables and secrets:

| Name | Kind | Value |
|---|---|---|
| `GCP_DEPLOYER_SA` | var | `terraform -chdir=infra output -raw deployer_sa` |
| `PROD_API_BASE_URL` | var | `terraform -chdir=infra output -raw api_origin` |
| `PROD_WEB_BASE_URL` | var | `terraform -chdir=infra output -raw web_origin` |
| `VITE_API_BASE_URL` | var | `terraform -chdir=infra output -raw api_origin` |
| `VITE_AUTH0_DOMAIN` | var | `dev-gncuqvfir0wv0t4l.us.auth0.com` |
| `VITE_AUTH0_CLIENT_ID` | var | the production SPA application's client id (F7) |
| `VITE_AUTH0_AUDIENCE` | var | `https://api.strengthinnumbers.app` |
| `VITE_APP_ENV` | var | `production` (the web build refuses any other value) |
| `AUTH0_PROD_TOKEN_URL` | var | `https://dev-gncuqvfir0wv0t4l.us.auth0.com/oauth/token` |
| `AUTH0_PROD_M2M_CLIENT_ID` | secret | the production M2M application's client id (F7) |
| `AUTH0_PROD_M2M_CLIENT_SECRET` | secret | its client secret |
| `DATABASE_URL_PROD` | secret | the F6 **owner** URL, never `sin_app`'s (read-only use: `migrate status`) |

### F9. First image

Push any commit to `main` (or re-run the latest `CI` run): the `publish` job now pushes
`<AR_IMAGE>:<sha>`. Check the run summary shows a digest, and the staging `smoke` job shows the steps
`Wait for staging to serve this commit` and `Staging API smoke (commit verified)` passing. Record the
repository size (Artifact Registry → `si`) and the free allowance you checked it against (AC3).

### F10. First release, rollback and roll-forward (AC31)

1. Actions → **deploy-prod** → Run workflow (no `sha`). The gate names the commit and digest, then the run
   waits for your approval. Approve.
2. Watch: migration check → API deploy (by digest) → revision check → web build → Firebase deploy → API
   smoke (commit + CORS) → web smoke (Firebase headers + commit). The summary is the release record.
3. Run it again with `sha` = the previous release: both go back. Then again with the newer one.
4. If a step fails, the failure table in Spec 15 §6.4 says what is live and what to do.

### F11. D4.d on Cloud Run — the go-live gate (AC28)

Production is not used until this holds. Send a request with forged headers:

```bash
curl -s -H 'X-Forwarded-For: 203.0.113.9' -H 'CF-Connecting-IP: 203.0.113.10' "$(terraform -chdir=infra output -raw api_origin)/healthz"
```

In Cloud Logging (Cloud Run → `si-api` → Logs), the matching `request completed` line's `client_ip` must be
**your real public IP**: not `203.0.113.9` or `203.0.113.10`, not a `10.x` / `169.254.x` / Google address.
Write the observed socket (`remoteAddress` on `incoming request`) and the `X-Forwarded-For` shape here:

| Observed | Then |
|---|---|
| A private / link-local socket, and the last `X-Forwarded-For` entry is your IP | `CLOUD_RUN_XFF_HOPS = 1` stands (the default) |
| The last two entries are your IP then a Google address | change `CLOUD_RUN_XFF_HOPS` to 2 and its test table, in a PR |
| No entry is reliably yours | the Spec 15 §6.2 fallback: key on the socket (coarse, unforgeable), in a PR |
| A public socket that is you | the rule already keys on the socket; nothing to change |

A `trust_proxy_suspect` warning with `reason: no-xff` or `unknown-proxy` means the assumption broke.

*Recorded at go-live:* (date, socket, header shape, decision)

### F12. Phone check and cold starts

Sign in on your phone at the `web_origin` and log a workout. Then, three times after at least 15 minutes
idle, time the first `curl -s -o /dev/null -w '%{time_total}\n' <api_origin>/healthz`. The target is under
10 seconds; record the three times and the peak memory from Cloud Run → Metrics here (BL-32 owns anything
slower).

*Recorded at go-live:* (three times, peak memory)

### F13. Break-glass (Actions unavailable)

- **API:** Cloud Run console → `si-api` → Edit & deploy new revision → an older image **by digest** from
  Artifact Registry.
- **Web:** Firebase console → Hosting → the site → **Release history** → the previous release → **Roll back**.
  (firebase-tools has no `hosting:rollback`; from the CLI, `hosting:clone <site>:<version-id> <site>:live`
  makes an older version live.)

Record what you did; the next `deploy-prod` puts both back on the pipeline.

---

## Done when

- The Render service is live and B4's `prisma migrate deploy` applied every migration folder to Neon (`prisma migrate status` → up to date).
- B5's `seed:catalog` reported `inserted` > 0 on first run and `unchanged` on a re-run.
- B6 a–c succeeded and d failed: the DB connection verifies Neon's certificate and hostname.
- The CI `smoke` job passes end to end against your Auth0 tenant.
- `render.yaml` is the source of truth — no manual service config drift.

Production is Part F (Spec 15).

Metrics and traces (Spec 13.0) are off on a first deploy. Turning them on, the local Grafana stack and Grafana
Cloud are in [`observability.md`](observability.md).

---

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Service won't boot, log says `Invalid configuration: AUTH0_ISSUER: must be https in production` | `NODE_ENV=production` + an `http://` issuer, or a missing trailing slash. |
| Boot fails on `WEB_ORIGIN` | Empty, `http://` in prod, has a path, or a wildcard. Use a bare `https://host[:port]`. |
| B4 `prisma migrate deploy` hangs or `P1001 can't reach database` | Used the Neon **pooled** host (`-pooler`) — switch to the direct host. Or the Neon compute is resuming from idle; re-run. |
| B4 fails `P1011`/TLS | `?sslmode=require` missing from the URL you passed. If it *is* there and you also have `sslaccept=strict`, the server certificate or hostname failed verification — run B6a to see the chain OpenSSL sees. |
| Boot fails: `DATABASE_URL: sslmode=verify-full is not supported by Prisma's engine` | You used libpq's mode. Prisma would silently downgrade it to `prefer`, so the app refuses it. Use `sslmode=require&sslaccept=strict` (B1). |
| B6 `openssl s_client` prints `Verify return code` ≠ 0 | Neon's chain isn't trusted by your local root store — usually a stale OS or a corporate TLS proxy. Try B6c (the image's own `ca-certificates`) before assuming Neon changed CAs. |
| B6d (negative control) *succeeds*, or fails with `Endpoint ID is not specified` | Strict mode is not validating (the endpoint-ID error is Neon replying at the Postgres protocol level, which only happens after a TLS handshake that should have been rejected). Check the URL actually carries `sslaccept=strict` (not `sslmode=strict`), and whether Prisma was upgraded since this was verified (6.19.x) — a major bump could change the `sslaccept` semantics. Do not deploy. |
| `GET /v1/personal-records` is empty on staging for a user who has finished workouts | B5a was skipped (rows exist only for workouts finished after the 07.0 deploy, plus exercises later touched). Run `records:rebuild`. |
| B5 `seed aborted: … changed an identifying field` | A live `catalog_key`'s `name`/`modality` was edited in `exercises.json`. Append-only: restore the old entry, mark it `"retired": true`, and add the new one under a new key. |
| B5 `seed aborted: … unknown primaryMuscleId` (or equipment) | The code isn't in `muscle-groups.json` / `equipment.json`. Add it there first. Codes are immutable once shipped. |
| `GET /v1/exercises` returns `[]` on staging | B5 was skipped — run the seed. |
| B5 seed fails: `relation "X" does not exist` (`code: 42P01`) | B4 was skipped, or `OWNER_DATABASE_URL` points at a different Neon branch than the one B4 was run against. Run `pnpm run db:migrate:status` first to confirm, then B4. |
| `prisma migrate status` / `migrate deploy` prints a `Datasource` host containing `-pooler` | You exported the **pooled** connection string. `migrate status` will still report correctly, but `migrate deploy` needs the **direct** host — pooled connections (PgBouncer transaction mode) don't support the advisory locks Prisma migrate uses. Drop `-pooler` from the host, or toggle pooling off in Neon's Connection Details, and re-export `OWNER_DATABASE_URL`. |
| Boot crash: `@prisma/client did not initialize yet. Please run "prisma generate"` | The runtime image has no generated client. Fixed in `Dockerfile` — the runtime stage runs `pnpm --filter @sin/api exec prisma generate` explicitly (`@prisma/client`'s postinstall can't find the schema in a pnpm monorepo). Don't remove that line. |
| Boot/query: `libssl`/`libquery_engine` load error, or `prisma:warn Prisma failed to detect the libssl/openssl version` | `node:22-slim` ships without `openssl`. Fixed in `Dockerfile` base stage (`apt-get install openssl ca-certificates`). |
| Render rollout stuck / unhealthy | `/healthz` isn't 200 — check the image actually started (`CMD` runs `node apps/api/dist/main.js`) and `PORT` is being read. |
| Smoke: `/readyz` → 503 | DB unreachable from the running service. Check `DATABASE_URL` on the service = the Neon string, and that the Neon project isn't disabled. A cold Neon compute can 503 the very first hit then recover. |
| Smoke: `/v1/_authcheck` → 401 instead of 200 | Wrong `AUTH0_AUDIENCE`/`AUTH0_ISSUER` on the service vs the tenant, or the M2M app isn't authorized for the API. |
| Smoke: `/v1/me` → **500** (first three checks pass) | The `user` table doesn't exist — **B4 migration not applied**, or applied to a different Neon branch/database than Render's `DATABASE_URL`. Re-run B4 with the owner string for the same Neon branch as Render's `DATABASE_URL`. Render holds the `sin_app` URL, which can't migrate. |
| Smoke: `/v1/me` → 200 instead of 401 | The Action is putting `email` on **M2M** tokens too (it should only run on the Login flow, not client-credentials), or the namespace differs between the Action and `AUTH0_CLAIM_NAMESPACE`. |
| Smoke: grant returns 401 `Unauthorized` | Bad/stale `AUTH0_STAGING_M2M_CLIENT_ID`/`SECRET` (e.g. from an old Test App after recreating the API). |
| Smoke: grant returns 403 `access_denied: Service not enabled within domain: <aud>` | No API in the tenant has that exact Identifier — typo, trailing slash, or wrong subdomain. The Identifier is immutable; recreate the API to match `AUTH0_AUDIENCE`. |
| Smoke: grant returns 403 `Client is not authorized to access …` | The M2M app isn't authorized for the API — API → **Application Access** tab, toggle the app on. |
| A tester's login shows "account deleted" | The account is inside the grace window. Restore it (the `UPDATE` above) or wait for the purge, after which the same login starts a fresh account. |
