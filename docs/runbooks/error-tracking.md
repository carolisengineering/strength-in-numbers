# Runbook — Error tracking (Sentry)

Spec: [13.1 — Error tracking](../specs/13.1-error-tracking.md).

Sentry is a hosted service that receives a small record of each unexpected failure (an **event**), groups identical
failures into one **issue**, and can email you when a new issue appears. The API sends events to it, and so does the
web app (Phase B, §9), whose stacks become readable with the source maps of §10.

Error tracking is **off unless configured**. With no `SENTRY_DSN`, the API never loads Sentry's package, sends nothing,
and logs one line, `error_tracking_disabled { reason: "no_dsn" }`. With no `VITE_SENTRY_DSN` (or a blank one, or
`VITE_APP_ENV=local`), the web app builds no Sentry client and sends nothing.

| Where | API | Web |
|---|---|---|
| Local | off (unset) | off |
| Tests / CI | off (`NODE_ENV=test` is refused even with a DSN) | off |
| Staging | on: `render.yaml`'s `si-api` block | on: `render.yaml`'s `si-web-staging` block (§9) |
| Production | off until go-live: `sentry_api_dsn` in `infra/prod.tfvars` | off until go-live: `VITE_SENTRY_DSN` in the GitHub `production` Environment (§7) |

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
   Create **`si-web`** the same way, platform **Browser JavaScript**, and skip its wizard too (the web builds its
   client by hand, Spec 13.1 §6.1). Give it the same settings as `si-api` (§2): IP addresses off, default scrubbers
   on, two keys `staging` and `production`, each rate limited to 100 an hour (§9.1 says why the web needs it most).
5. **Tokens** for the web's source maps come later, one per place, each made in Sentry's UI: `si-web-staging-upload`
   for Render (§10.1) and `si-web-production-upload` for the GitHub `production` Environment (§7). Never make one with
   `sentry token create`: it prints the value, and the value must reach only Render or GitHub.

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
| `si-web`'s `staging` DSN | `render.yaml`, `si-web-staging` block, `VITE_SENTRY_DSN` (`value:`) | Committed. Built into the JavaScript, so a change needs a rebuild (§9) |
| `si-web`'s `production` DSN | the GitHub `production` Environment, variable `VITE_SENTRY_DSN` | Read only by `deploy-prod`'s "Build the web" step. Empty until go-live (§7), so production sends nothing |
| `SENTRY_ORG` = `carolisengineering`, `SENTRY_PROJECT` = `si-web` | `render.yaml`, `si-web-staging` block (`value:`); the `production` Environment's variables | Committed for staging. Only the web build reads them (§10) |
| the upload token | Render dashboard, `si-web-staging`, `SENTRY_AUTH_TOKEN` (`render.yaml` has it with `sync: false`); the `production` Environment's **secret** `SENTRY_AUTH_TOKEN` | Never committed, never a `VITE_` name. One token per place (§10) |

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
5. **The web.** Make the production token as in §10.1, named `si-web-production-upload`, and paste it into GitHub:
   the repository's *Settings → Environments → production*, secret `SENTRY_AUTH_TOKEN`. In the same Environment add
   three variables: `SENTRY_ORG` = `carolisengineering`, `SENTRY_PROJECT` = `si-web`, and `VITE_SENTRY_DSN` = the
   `si-web` **production** key's DSN. The production CSP (`firebase.json`) already names the ingest origin.
6. Release with `deploy-prod`. In its "Build the web" step the upload shows as in §10.2; a failed upload is a yellow
   `::warning::` annotation on the run, and the deploy carries on. Then repeat §9.3 and §10.3 against production,
   with environment `production`.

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

## 9. The web (Phase B)

The web app sends a report to Sentry only for a failure it already reports to `reportError` (Spec 13.1 §6.1): what
React and the window nets catch, the unexpected API and Hevy errors, a forced sign-out. Each event holds the place it
came from (`source`, `op`), the error's class, an API problem's status and slug, the request id and up to 30 code
locations on the app's own scripts. Never a message, the page URL, the user, breadcrumbs or `contexts`.

### 9.1 The project and its keys

Create `si-web` as in §1 step 4, with §2's settings. **Both keys need the 100-an-hour rate limit**, more than the API
does: the web's limits (20 distinct events, each sent once) are per page load, so many open tabs, many reloads or
many lifters together aren't limited at all on the device. The key's limit is the only one that holds across them.

### 9.2 Where the DSN goes

- **Staging:** `render.yaml`, `si-web-staging` block, `VITE_SENTRY_DSN` as a plain `value:`. Vite builds it into the
  JavaScript, so it takes effect on the next build: a PR to `main`, then Render's automatic deploy.
- The DSN's host, `o<org id>.ingest.us.sentry.io`, must also be in the CSP's `connect-src`, in `render.yaml` and
  `apps/web/firebase.json` alike. `assert-render-yaml.mjs` and `assert-firebase-json.mjs` (CI's `web-build` job)
  fail if the two hosts differ, if there is a second Sentry origin or a wildcard.
- The web refuses (and warns once in the browser console, naming `VITE_SENTRY_DSN`) a DSN that isn't `https`, isn't
  on `.ingest.us.sentry.io`, has a key with anything but letters, digits and `_`, or has a secret part. The app
  still starts; it just sends nothing. CI's `assert-render-yaml.mjs` refuses the same DSNs in `render.yaml`, so a typo
  fails the PR instead.
- **Production:** not yet. Phase C passes the `production` key's DSN to `deploy-prod`.

### 9.3 Check it works on staging (AC35, AC36)

After the merge that turns it on, and after any change to the `si-web` key:

1. Wait for Render's `si-web-staging` deploy and for CI's post-deploy smoke to pass (it checks the live CSP).
2. Open the staging site, signed in or not, and open the browser's developer console.
3. Run: `setTimeout(() => { throw new TypeError("sentry check") })`.
4. In the console: no Content Security Policy error. (If you see one naming `ingest.us.sentry.io`, the CSP and the DSN
   disagree; see 9.2.)
5. In Sentry, **Issues** for `si-web`, environment `staging`: one new issue, type `TypeError`, tags `source` =
   `window`, `op` = `error`, and `release` = the deployed commit. The message "sentry check" is **not** there: the
   app never sends a message. The event has **no stack**: code typed in the console runs outside the app's scripts
   (Chrome calls it `<anonymous>`), and the app sends only frames from its own scripts.
6. Open the event's JSON (AC36): no `user`, no IP address, no `request`, no page URL, no `breadcrumbs`, no cookies
   and no `contexts`. `sdk.settings.infer_ip` is `never`.
7. In Sentry, check both `si-web` keys show the 100-an-hour limit, and the project has IP addresses off and the
   default scrubbers on.
8. **Grouping:** reload the page (within one page load the app sends a repeat only once), then run a throw of a
   different class: `setTimeout(() => { throw new RangeError("sentry check 2") })`. It should be a **second** issue.
   A console throw has no app frames, so it is grouped by `source`, `op` and class; a second `TypeError` from the
   console would join the first issue. Grouping by where in the code an error happened (Sentry's own grouping, for
   errors with frames) shows on step 9's event.
9. **A stack (AC35 (b)):** the console throw has no app frames, so make the app fail by itself. Sign in, open
   **Profile**, and in the console run:
   `Storage.prototype.setItem = () => { throw new DOMException("check", "QuotaExceededError") }`
   Do nothing else, so no other save throws. Then choose **Light** or **Dark** on Profile, whichever the page isn't
   on (not **System**: choosing it removes the stored value and writes nothing, so nothing is refused). The page
   switches theme (it holds the choice for this visit), and Sentry gets one new issue in `si-web`: tags `source` =
   `device-preference`, `op` = `write`, `preference` = `theme`, with a **stack** whose frames are all on the staging
   site's own scripts. Without uploaded maps they are minified (short names, one long line); with them (§10) they
   name the app's source files, `src/ui/theme.ts` among them. **Reload the page afterward:** the
   override lasts only until then, and nothing was stored.
10. Resolve the test issues.

A browser with an ad blocker or strict tracking protection may block requests to `sentry.io`: the app works, but its
events never arrive. If a check shows nothing, try a plain browser window first. (Spec 13.1 O3: a tunnel through the
API would avoid this, and is deliberately not built.)

### 9.4 Turning the web off (rollback)

1. **No deploy:** disable the `si-web` key in Sentry, as in §8 step 1.
2. **Config:** in `render.yaml`'s `si-web-staging` block, set `VITE_SENTRY_DSN`'s value to `""` (blank means off).
   Don't delete the key: Render may leave the old value on the service. The CSP checks accept the blank value, and
   the CSP may keep the ingest origin. Merge, and Render rebuilds without the client.
3. **Code:** revert the PR.

### 9.5 When CI's size check fails

`assert-bundle-budget.mjs` (CI's `web-build` job) fails when the built JavaScript, gzipped, is over
`apps/web/bundle-budget.json`'s `max_gzip_bytes` (the last recorded size plus 2 KiB). Sentry's client added 21.3 KiB
(Spec 13.1 D6). If the growth is something you meant (a new feature, an SDK upgrade), run
`pnpm --filter @sin/web run build`, then `pnpm --filter @sin/web run assert:bundle-budget --record`, and commit the
new `bundle-budget.json` with the change. If you didn't mean it, look for a new dependency or an import that pulls a
large package in. An SDK upgrade that grows Sentry's share past 30 KiB over `before_sentry_gzip_bytes` is a spec
question (§6.2 option D), not a `--record`. `--record` prints how far the new size is above `before_sentry_gzip_bytes`
and warns past 30 KiB; that figure includes every feature added since, so read the warning as "check Sentry's share",
not as a failure.

The check builds without a token. A build with one (staging, production) also carries Sentry's debug-id snippet
in each chunk (§10), a short snippet the budget never measures; that is accepted (Phase C design §6).

## 10. Source maps (Phase C)

A **source map** translates a minified location (`index-3fa9.js:1:48211`) back to the app's source file and line.
The web build makes maps only when `SENTRY_AUTH_TOKEN` is set: it uploads them to `si-web` under the deployed commit,
then deletes them, so nothing it serves holds one. Without the token the build is exactly the build without Sentry,
byte for byte. The token is the only secret this adds. A guard inside the build fails it if a map, a map comment, the
token or a wrong commit stamp would be served.

### 10.1 The staging token (in Sentry's UI, by you)

1. In Sentry, *Settings → Developer Settings → Organization Tokens → Create New Token*. Name it
   `si-web-staging-upload`. Its scope is fixed (`org:ci`): it can upload maps and create releases, nothing more. The
   page shows the organization slug, `carolisengineering`, which `render.yaml` already names.
2. Copy the token once, straight into Render: `si-web-staging` → *Environment* → `SENTRY_AUTH_TOKEN`, then *Save*.
   Nowhere else: not a file, a chat or a Claude session.
3. Redeploy: *Manual Deploy → Deploy latest commit* (or let the next merge do it).

### 10.2 What the build log says

- **Uploaded:** the plugin's lines naming the release (the commit) and the files it uploaded, and no line starting
  `source maps not uploaded`.
- **No org or project:** with the token set but `SENTRY_ORG` or `SENTRY_PROJECT` empty, one line
  `source maps not uploaded: SENTRY_ORG or SENTRY_PROJECT is not set`, and no maps are made. Set the missing value.
- **Not uploaded** (Sentry down, a bad or revoked token): one or two lines like
  `source maps not uploaded: Failed to create release: 401 Unauthorized`, then the plugin's own line saying it kept
  the maps in a temporary folder on the build machine (not in what is served). The build still succeeds and serves
  the same app; its errors stay minified. Fix the token and redeploy.
- **Slow:** each request to Sentry times out after 30 seconds and is retried twice, so a hung Sentry adds minutes to
  the deploy and then warns. It never fails the deploy.
- **`sin-build-guard: this build would serve what it must not`:** the build fails, and Render keeps serving the last
  good deploy. The lines under it name each file and what it holds (a source map file, a sourceMappingURL comment
  line, the upload token, a sin-commit meta that differs). Don't retry: that is a code problem, and a PR fixes it. To
  deploy meanwhile, take uploads off (§10.5).

### 10.3 Check it (after the first upload, and after a token change)

1. **No map served.** Open the staging site, view the page source, and take the script's name
   (`/assets/index-….js`). Run `curl -s https://si-web-staging.onrender.com/assets/index-….js.map | head -c 120`. The
   body must be the app's HTML (`<!doctype html>`): Render answers every unknown path with `index.html` and status
   200, so check the body, not the status. JSON starting `{"version":3` is a served map: take uploads off (§10.5)
   and tell Claude.
2. **The chunk.** `curl -s https://si-web-staging.onrender.com/assets/index-….js | grep -c sourceMappingURL` prints
   `0`, and the same with `grep -c sentry-dbid-` prints `1` or more: that is the debug id Sentry matches the map by.
   (The `//# debugId=` comment goes only into the uploaded copy, so the served file has none.)
3. **In Sentry:** `si-web` → *Releases* → the deployed commit lists the uploaded files (an artifact bundle).
4. **A readable stack (AC35 (b)):** repeat §9.3 step 9. The event's frames now name the app's source files
   (`src/ui/theme.ts` among them, sometimes shown as `../../src/…`), and its release is the deployed commit. Reload
   the page afterward and resolve the issue.

### 10.4 Rotate or revoke a token

Make the new token as in §10.1, paste it over the old value in Render, redeploy, check §10.2's log, then revoke the
old token on the same Sentry page. Revoking first also works: deploys warn `401` until the new one is in. The staging
and production tokens are separate, so revoking one leaves the other working.

### 10.5 Turn uploads off (rollback)

Delete `SENTRY_AUTH_TOKEN`'s value in Render's `si-web-staging` environment and redeploy. The build is then the build
without Sentry's plugin: no maps made, nothing uploaded. (`render.yaml` lists the key with `sync: false`, so a
blueprint sync never puts a value back.) Error events keep arriving, minified. Maps already uploaded stay in Sentry
until its retention ends; delete them from the release's page if you want them gone sooner. Production: delete the
`production` Environment's `SENTRY_AUTH_TOKEN` secret.

### 10.6 A build with a token on your own machine

Nothing needs one. If you ever run one, the build sets `SENTRY_CLI_NO_TELEMETRY=1` and points `SENTRY_CONFIG_DIR` at
a new temporary folder itself (removed when the build ends), so the upload tool sends no telemetry of its own and
leaves your Sentry CLI's `~/.config/sentry` alone (without that, it rewrote that database's cache once when this was
built). If your shell already sets `SENTRY_CONFIG_DIR`, the build keeps it and the upload tool uses that folder.
