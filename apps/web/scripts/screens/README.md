# Screenshot harness (Spec 17.0 §6.10)

```
pnpm --filter @sin/web run screens
```

This renders every logged-in screen with a fake Auth0 module and fake API data, plus the logged-out front door (Spec 17.3: the landing, its focused button, `Resuming your session…` via the Auth0 hint cookie, a 320 x 568 landing under `mobile-320/`, and the landing under the Dark override). The front door's layout measurements go to `_report.json` under `frontDoor`, and any violation fails the run. It captures each screen in light and dark, at 390 px (phone, 2×) and 1280 px, into `apps/web/.screens/<theme>/<device>/`, which is gitignored. Each screen gets a viewport PNG, a full-scroll `-full.png` and a `.layout.json`. The JSON lists every control's box, small tap targets, overlapping controls, and what the sticky bars cover. `_report.json` collects unmatched API calls and console errors. The run takes a few minutes.

**Options**
- `SCREENS_THEMES=light` captures one theme; `SCREENS_DEVICES=mobile` captures one viewport.
- `SCREENS_KEEP_SERVER=1` leaves the server running afterward, so you can browse the fake app at http://localhost:5287.
- `SCREENS_PORT` changes the port.
- `SCREENS_CACHE=1` reuses a kept run of exactly this code, or keeps this one if it passes; `SCREENS_CACHE=refresh` shoots, then replaces the kept run; `SCREENS_CACHE_KEEP` is how many runs `screens:compare --prune` keeps (default 6). See "Repeatable runs, kept runs and comparing (#459)" below.

**Checks that fail the run (Spec 17.13 Phase C)**
- **Tap targets.** Every enabled, visible control on every screen is at least 44 × 44 px. A radio or checkbox counts its label's box. An input whose value is wider than its field is reported separately as `clippedInputs`, and fails the run only on the session screens, because the 80-character name fixture is meant to overflow its field.
- **Zoom.** `zoomPass` captures its screens (active workout, picker, edit sheet, routine item sheet, History, exercise page, summary, routine editor, Profile, the three offline-finish screens, and Spec 17.14's `z13-heavy-weight`, "187.5" typed in the panel's Weight, and `z14-plank`, a duration exercise current) in the light theme at 320 × 568 (`mobile-320-reflow/`) and at 390 × 844 with the root font size at 144% (`mobile-144pct/`, the top of the iPhone's normal Text Size slider) and at 200% (`mobile-200pct/`). A screen fails on sideways scroll of the page, `<main>` or an open sheet's body, on an overlap, or on a primary action outside the viewport after scrolling it into view. A small target, a clipped input or a sheet-row problem on a zoom shot is a zoom finding too, and the run-wide checks skip those shots. A finding that isn't fixed gets a `docs/backlog.md` entry and a `ZOOM_KNOWN` row (`{ shot, item, bl }`, matched exactly); the list is empty since Spec 17.14, and a row that matches nothing on a shot that ran fails the run. Results go to `_report.json` under `zoom`; an empty `zoom` on a mobile run fails too.
- **Large-text layout** (Spec 17.14). `layoutChecks` runs on every zoom screen: each stepper's group, the panel's `.fields` (`[data-panel-actions]`' parent) and each routine editor card (`[data-editor-card]`) must show its stacked layout exactly when its content box is below its threshold (`CONTAINER_REM`: `stepper` 13.5rem, `panel` 13rem, `editor-card` 14rem, the same literals `ui/breakpoints.test.ts` pins), and at a 16 px base no container may be below its threshold. The same checks run at 16 px on `01-workout-active`, `08-routine-editor` and `94-log-result-amrap` (every device and theme), and on `d12-workouts-live` and `d5-routine-editor` at every desktop size; those go to `_report.json` under `layout`, and any finding, or a run that reports none, fails. On `z1-workout` at 144% and 200%, `panelChecks` fails on a band under the exercise name (the head taller than the name) and on a running rest (seeded in storage, then a reload) that moves the steppers.
- **Desktop** (Spec 17.12 AC11, AC12). `desktopPass` captures `DESKTOP_SCREENS` (Workouts, History, Exercises, Profile, the routine editor: `d1`–`d5`) in both themes at 1440 × 900, 1280 × 800 and 1024 × 768 (`desktop-1440/`, `desktop-1280/`, `desktop-1024/`), at 820 × 1180 (`tablet-820/`), and as a 1280 × 800 window at 200% zoom (`desktop-1280-200pct/`, AC31): 640 × 400 CSS px at twice the pixel density, as a browser lays it out, so the phone shell. Raising only the root font size would keep the desktop layout, a page no lifter sees. A shot fails on sideways scroll, a rail link under 44 px tall, or an overlap; the wide sizes must show the rail and no header or bottom nav, the tablet the header and bottom nav and no rail, and at 1024 `<main>` must be 784 px wide (AC12, ± 1). `d6-long-name` (1024, a 60-character display name, `makeHandler`'s `meName`) checks the rail stays 240 px and its user link doesn't overflow. The 200% shots count as zoom shots for the run-wide checks (`ZOOM_SHOT`). Phases B–D add their shots to `DESKTOP_SCREENS`; an entry with `panes: true` also gets `checkPanes` at the three desktop sizes (one `h1`; one `nav`, one `main` and the two panes, which carry no role of their own, D7; no two regions sharing a name; both panes scroll on their own; a list row with `aria-current`), and `editBar: true` checks the edit screen's Done bar ends at the detail pane's bottom (± 1 px). History's are `d2`, `d7-history-workout` and `d8-history-edit`. Results go to `_report.json` under `desktop`; an empty `desktop` on a desktop run fails too.
- **Keypad frame.** In `01k-workout-keyboard-up` the header has no box, `<main>` ends at or above the frame's bottom, and it scrolls (`keyboardFrame`).

**Repeatable runs, kept runs and comparing (#459)**

Two runs of the same code produce the same files, byte for byte, so a comparison shows only what a change changed.
- **One instant.** Every fixture time and every page's clock start at `FIXED_NOW` in `data.mjs`: Wednesday 10 June 2026, 10:30 in Chicago (the harness's time zone). That is why every shot shows that day, and why elapsed clocks read the same on every run.
- **The page clock.** Each context opens through `openContext`, which installs Playwright's clock at that instant and pauses it. The Hevy steps are the exception: they open with `{ clock: "running" }`, because the pacer's waits are real network spacing. Each `tryStep` puts every paused clock back to `FIXED_NOW`. A paused clock also holds back timers due now, so a small pump fires only those (`runFor(0)`, every 25 ms), and page time never moves by itself. `settle` advances the clock 1 s (past `useNow`'s tick, the draft debounce and the step settle delay), then waits, in real time, until no request is in flight and the page's markup has held still for 150 ms.
- **A new wait.** A wait on one of the app's own timers is `appWait(page, ms)`: it advances the paused clock (no real time passes). A wait on the browser (layout, scrolling, focus) is `page.waitForTimeout` with a `// browser: <reason>` comment on its line; a unit test fails on a bare one.
- **Screenshots** disable animations and hide the caret.
- **`.screens/` is emptied** at the start of every run, so no earlier, wider run's files linger in it. Vite's dependency cache (`.screens/.vite-cache`) stays: Vite serves from it during the run. The store and comparisons leave it out.
- **Chromium runs with `--disable-partial-raster`.** Otherwise it redraws only what changed, and an edge's anti-aliasing depends on the order of earlier repaints, which varies with timing.
- **The fake API's own ids** (a copy, a set, a section, an added exercise) are numbered in request order per context (`a9000000-…`), never random, so URLs and orders match between runs.
- **No fixed start after `FIXED_NOW`.** A workout that starts later than the page's clock reads 0:00, so a unit test holds every fixture `startedAt` to it. Minor 530's long moment (a start on Sep 30) sets its context's clock to `LONG_MOMENT_NOW`, 66 days on, instead.
- **No silent hang.** A step still running after 5 minutes (`STEP_MAX_MS`, real time) is skipped with its name, its contexts closed, and the run fails. The zoom and desktop passes run outside steps and aren't covered.
- **Every run builds `@sin/web`'s workspace packages first**, because the fake API imports `@sin/core` from its build.

**The store.** A passed run can be kept, under a key for exactly what it draws: the git trees of `apps/web` and `packages`, `pnpm-lock.yaml` (which pins Playwright and so Chromium), `tsconfig.base.json`, `.npmrc`, the theme and device selection, and the machine's platform and OS release (a system update can change how fonts are drawn, so a run kept before it would differ in nearly every PNG; key version 2 shot every kept run again once). Kept runs live in `<git common dir>/sin-screens/<key>/`, shared by every worktree and tracked by none. A run being kept is written to its own `<key>.partial-<pid>-<random>` folder, so two worktrees keeping one key never share one.
- `SCREENS_CACHE=1 pnpm --filter @sin/web run screens`: on a kept key, copy the kept run into `.screens/` and shoot nothing; otherwise shoot, and keep the run if it passed.
- `SCREENS_CACHE=refresh`: shoot, then replace the kept run.
- A tree with uncommitted changes under those paths never reads or writes the store (it says so), because its key can't name what it draws. A run is kept only if the tree still has the key it started with: an edit or a commit during the run means it isn't kept.
- `pnpm --filter @sin/web run screens:compare --prune` keeps the newest 6 (`SCREENS_CACHE_KEEP` overrides, a whole number of at least 1); it removes a partial only once it is over an hour old, so a keep running elsewhere is left alone; a comparison mentions the size once the store is over 3 GiB.

**Comparing two commits**

```
pnpm --filter @sin/web run screens:compare main
pnpm --filter @sin/web run screens:compare <base-ref> [--head <ref>] [--no-cache]
```

The base is shot in a temporary detached worktree (install, build `@sin/web`'s dependencies, then `run.mjs` on a free port), unless a passed run of it is kept. The head is the working tree, or `--head <ref>` the same way as the base. `--no-cache` shoots both and keeps nothing. The counts and each path that differs or is on one side only are printed and written to `apps/web/.screens-compare/report.txt`, with both copies of each differing file beside it (`<name>.base.png`, `<name>.head.png`). `_report.json` is compared with the server's port masked. Exit 0: every file matches; 1: something differs or is on one side only; 2: no comparison (a bad ref, a failed base run, or a head run that failed its checks, after still writing the report). A base from before the fixed clock is refused, because its runs never match themselves. Ctrl-C (or SIGTERM) stops it with exit 130 and removes the temporary checkout and folders.

**How it works**
- `run.mjs` starts Vite with `vite.config.mjs`. That config aliases `@auth0/auth0-react` to `fake-auth0-react.js`, which reports a signed-in user. `capture.mjs` then drives Playwright's Chromium.
- Playwright intercepts `/v1/*` and serves `data.mjs`. Before capturing anything, the script checks every payload against the real `@sin/core` schemas, so the app's strict local parsing accepts them.

**Safety:** the fake auth module would bypass login if it ever shipped, so three things keep it out of the production app:
- It's reachable only through this directory's Vite config. The app's `vite.config.ts` and `src/**` never reference `scripts/screens/`, and a unit test checks this.
- `assert:build-output` fails if its marker string appears in `dist/`.
- The data is clearly fake example data.

It's a dev tool, like the `bench:*` scripts, and isn't run in CI.
