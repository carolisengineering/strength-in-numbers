# Runbook — Error tracking (Sentry)

Spec: [13.1 — Error tracking](../specs/13.1-error-tracking.md).

Sentry is a hosted service that receives a small record of each unexpected failure (an **event**), groups identical
failures into one **issue**, and can email you when a new issue appears. The API sends events to it; the web app will
in Phase B.

Error tracking is **off unless configured**. With no `SENTRY_DSN`, the API never loads Sentry's package, sends nothing,
and logs one line, `error_tracking_disabled { reason: "no_dsn" }`.

| Where | API | Web |
|---|---|---|
| Local | off (unset) | off |
| Tests / CI | off (`NODE_ENV=test` is refused even with a DSN) | off |
| Staging | on: `render.yaml`'s `si-api` block | Phase B |
| Production | off until go-live: `sentry_api_dsn` in `infra/prod.tfvars` | Phase B |

What an event holds is fixed in code and listed in Spec 13.1 §5.2 and §7: the event name, the error's class name, a
Prisma or Postgres code, the route template (never the URL), the problem slug, the request id, the trace id, code
locations, the commit and the environment. Never a message, body, header, query string, user id, email or IP.

---

## 1. The account (once)

Sentry's menus get renamed from time to time. The names below are as of December 2026; if one has moved, search
Sentry's settings for the setting's name.

1. **Create the organization** at sentry.io on the free **Developer** plan. When asked for the **data storage
   location, choose US.** It is fixed for the organization's life, and the API refuses a DSN on any other region's
   host (the host must end `.ingest.us.sentry.io`).
2. **Read the plan's numbers** in *Settings → Subscription* (or *Usage & Billing*): the monthly error quota (about
   5,000 when this was written) and the retention period. Write them here:
   - Monthly error quota: ___
   - Retention: ___ days
3. **Turn on spike protection:** *Settings → Spike Protection*, on for every project. It stops a sudden flood from
   spending the month's quota.
4. **Create the project `si-api`**, platform **Node.js**. Skip the setup wizard's install steps: the code is
   already written, and its instructions (`Sentry.init`, `@sentry/node`) are not how this app uses Sentry.
   Phase B adds `si-web` (Browser JavaScript) the same way.

## 2. The project's settings (`si-api`)

In *Settings → Projects → si-api*:

1. **Security & Privacy:**
   - **Prevent Storing of IP Addresses:** on.
   - **Data Scrubber:** on, with **Use Default Scrubbers** on.

   The app already sends no IP, user or request data; these are a second layer in case that ever changes.
2. **Client Keys (DSN):** the project starts with one key. Rename it `staging`, and add a second key named
   `production`. Two keys mean either can be switched off without touching the other.
   - On **both** keys, set a **rate limit** (*Configure → Rate Limit*) of **100 events per hour**. The API limits
     itself to 20 an hour, but it counts in memory, one process at a time. Crashes and failed boots are always sent,
     so during a database outage every new start that fails its boot checks sends one, and the web app's retries
     keep causing new starts. The key's limit is the cap that holds across processes.
   - A **DSN** is the key's URL, `https://<public key>@o<org id>.ingest.us.sentry.io/<project id>`. It is
     public by design: it can only send events, never read them. That is why it can sit in `render.yaml`. A
     leaked DSN can be spammed; the rate limit and the key's **Disable** switch cover that.

## 3. Where each value goes

| Value | Where | Notes |
|---|---|---|
| `si-api`'s `staging` DSN | `render.yaml`, `si-api` block, `SENTRY_DSN` (`value:`) | Committed. A change is a PR |
| `SENTRY_ENVIRONMENT=staging` | `render.yaml`, `si-api` block | Committed |
| `si-api`'s `production` DSN | `infra/prod.tfvars`, `sentry_api_dsn` | Empty until go-live (§7). `run.tf` sets `SENTRY_DSN` and `SENTRY_ENVIRONMENT=production` only when it isn't empty |
| `SENTRY_BOOT_CHECK=1` | Render dashboard (staging), or `sentry_boot_check = true` in `infra/prod.tfvars` | For one deploy only (§4), never committed for staging |

The API reads only these three variables:

| Variable | Allowed | Anything else |
|---|---|---|
| `SENTRY_DSN` | an `https` DSN on `*.ingest.us.sentry.io` with a numeric project id | off, logged as `error_tracking_disabled` with reason `no_dsn` (unset or empty), `bad_dsn` or `wrong_region` |
| `SENTRY_ENVIRONMENT` | exactly `staging` or `production` | off, reason `bad_environment` |
| `SENTRY_BOOT_CHECK` | `1` | no boot check |

The release is not a variable: it is the deployed commit (`SIN_COMMIT` in the image, else Render's
`RENDER_GIT_COMMIT`). A local run has none, and its events carry no release.

A wrong value never stops the API: it means "off" plus one log line.

## 4. Check it works on staging (AC34)

Do this after each change to the Sentry settings or the `si-api` key, and once after Phase A merges.

1. In the Render dashboard, open **si-api → Environment**, add `SENTRY_BOOT_CHECK` = `1`, and save. Render
   redeploys.
2. In the deploy's logs, find, in this order:
   - `error_tracking_enabled` with `"environment":"staging"` and `"release"` = the deployed commit;
   - `error_tracking_boot_check`, logged after the event was handed over and the send was given up to 2 s;
   - `api_listening`.

   If you see `error_tracking_disabled`, its `reason` says which value is wrong (§3). If you see
   `error_tracking_failed { "stage": "send" }`, Sentry refused or couldn't be reached: check that the key isn't
   disabled and that the DSN is the `staging` key's.
3. In Sentry, open **Issues** for `si-api` (set the environment filter to `staging`). One issue, `sentry_boot_check`,
   at level **info**. Open its event and check:
   - **Tags:** `environment` = `staging`, `release` = the deployed commit, `event` = `sentry_boot_check`.
   - The event's JSON (the **{ }** or *JSON* link at the top of the event): no `user`, no IP address, no `request`,
     no `breadcrumbs`, no cookies (AC36). `server_name` is `si-api`.
4. **Remove `SENTRY_BOOT_CHECK`** in the Render dashboard and save. The redeploy logs no boot check.
5. Resolve the issue in Sentry (it's a test).

To check from your own machine instead: set `SENTRY_DSN` to the staging DSN, `SENTRY_ENVIRONMENT=staging` and
`SENTRY_BOOT_CHECK=1` in `apps/api/.env`, run `pnpm --filter @sin/api run dev`, and look for the event as in step 3.
Remove the three lines afterward: a local run with them sends real events.

## 5. The alert rule (AC37)

In Sentry, *Alerts → Create Alert → Issues*, for project `si-api`:

- **When:** "A new issue is created".
- **If:** "The event's `environment` tag equals `production`".
- **Then:** "Send a notification to" yourself (email).
- **Name:** `si-api: new production issue`.

Staging gets no rule: its issues are read when needed.

Before go-live, prove the rule works: duplicate it with the environment set to `staging`, repeat §4, check that the
email arrives, then delete the copy.

## 6. Reading what came in

- **Issues** (filter by environment): one row per kind of failure. An API issue's tags lead elsewhere:
  - `request_id` is the `reqId` of the request's log lines in Render (or Cloud Logging), which hold the `user_id`
    and the rest of what happened. Search the logs for it.
  - `trace_id` opens the request's trace in Grafana (Spec 13.0).
  - `suppressed` = how many identical failures the API dropped before this event.
- **How much is used:** *Stats* (or *Usage*) shows events accepted and dropped this month against the quota. Past the
  quota Sentry refuses events and both SDKs drop them silently; nothing a lifter sees changes.
- The API sends **at most one event per kind of failure (event, class, code, sqlstate, route) every 30 minutes, and
  at most 20 an hour** in total. Crashes (`process_fatal`), failed boots (`startup_failed`) and the boot check are
  always sent. So one failure in a loop shows as one event with a `suppressed` count, not a flood.

## 7. Production (go-live)

After Spec 15's Part F (`docs/runbooks/first-deploy.md`), and with everything here checked on staging:

1. Put the `si-api` **production** key's DSN in `infra/prod.tfvars` as `sentry_api_dsn`, and set
   `sentry_boot_check = true`. Commit it (the DSN is public).
2. Apply by hand (`terraform -chdir=infra apply -var-file=prod.tfvars`, as in Part F). Never from CI.
3. Release with `deploy-prod`. Repeat §4 against `si-api` with environment `production`.
4. Set `sentry_boot_check = false`, commit and apply again.

## 8. Turning it off (rollback, AC39)

From fastest to slowest:

1. **No deploy:** in Sentry, *Client Keys*, **Disable** the key. Sentry refuses its events within minutes; the API
   keeps running and logs at most one `error_tracking_failed { "stage": "send" }` an hour.
2. **Config:** staging: in `render.yaml`'s `si-api` block, change `SENTRY_ENVIRONMENT`'s value to `"off"` (quoted,
   or YAML reads it as `false`), a value the API refuses (`bad_environment`). Don't just delete the two keys: Render
   may not remove a variable from the service when it disappears from the file, so tracking could stay on. Change the
   AC16 case in `apps/api/test/unit/error-tracking/wiring.test.ts` in the same PR. If only the dashboard is
   changed, the next blueprint sync puts the old value back. Production: set `sentry_api_dsn = ""` and apply. Either
   way the API logs `error_tracking_disabled` and never loads Sentry.
3. **Code:** revert the PR. Nothing is stored in the app's database, so there is nothing to undo.

## 9. The web (Phase B) and source maps (Phase C)

Not built yet. Phase B adds the `si-web` project, its keys, the web's `VITE_SENTRY_DSN` and the CSP change; Phase C
adds the source-map upload and its tokens. Each phase extends this runbook.
