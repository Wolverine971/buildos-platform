<!-- docs/testing/AGENT_GOTCHAS.md -->

# Agent gotchas

> Last updated: 2026-12-03

- **Status:** Active reference
- **Scope:** Traps that have cost a coding agent (Claude Code, Codex) real time or money in this
  repo, and the fix for each. Read before debugging a "weird" failure, applying a migration,
  touching dependencies, or checking the app in a browser.
- **Source:** moved out of Claude Code's private memory on 2026-12-01 so every agent sees it.
  Each line was true when written; verify against code before relying on it, and fix or delete
  a line when it stops being true.

## Local dev touches production

- Web tests can send transactional email through the configured Gmail account even with an
  in-memory database. Mock `EmailService` or inject a fake mailer before exercising a send.
  The cross-user isolation test previously sent to `dj-secret@example.com` and bounced back to DJ.
- Local web and worker dev read and write the **production** database. `supabase db query
--linked` is production too.
- A local worker (`pnpm --filter @buildos/worker dev`) reads the prod queue: a local capture can
  start a paid job a few minutes later. Cancel the job or delete the item.
- Toggling calendar filters locally saves `user_calendar_preferences` in prod.
- Opening then closing an earlier chat is not read-only: closing POSTs
  `/api/chat/sessions/<id>/close`, bumps `updated_at`, and can queue a re-summarize job. Use a
  synthetic project, and say which real chats were opened.
- Never send a chat message in a browser check without the owner's OK: the turn runs on the prod
  chat worker and costs money.
- Sign in only as the test account ([TEST_ACCOUNTS.md](TEST_ACCOUNTS.md)).
- The second test account has never finished setup, so its home screen is the setup screen
  ("How do you want to start?"), not the app (seen 2026-12-07). To picture something on a home
  screen in a two-person check, make the second account the giver and the main test account the
  receiver (`apps/web/scripts/document-share-shots.mjs` does). Its setup window also opens over
  the project card on `/` and ignores Escape, so Playwright clicks there time out; hide
  `.modal-root` with a style tag and use `dispatchEvent('click')` (`nested-join-e2e.mjs`). Block
  `**/api/daily-briefs/ensure-today` in the browser context so opening home can't start a paid
  brief.
- Other sessions test on the same test account at the same time, and their cleanup can delete
  your pending queue jobs (2026-12-04: a scheduled agent job's run waited as a pending job for 3
  minutes, a sweep deleted it, and the run sat "queued" for 20 minutes until the stranded-run
  sweep would have restarted it). `dropQueuedJobs` now spares `agent_run` jobs; for a live agent
  test, still start the run right away rather than minutes out.
  Their resets can also delete your fixture project in the middle of a run (2026-12-16: about 20
  live chat turns on the account, and `artifact-card-e2e.mjs` failed halfway with its project
  gone, then reads 0 versions and 403s). If a run fails all at once like that, look at
  `queue_jobs` for the account (`agentic_chat_turn` rows from someone else) and rerun when they
  stop, rather than debugging the code.
- The test account can be at the limit of three active agent runs (2026-12-02: three
  `proposal_ready` runs from September with no project). A fixture `agent_runs` insert for it then
  fails with `agent_run_limit_exceeded`. Give fixture runs to the second test account
  (`apps/web/scripts/live-work-e2e.mjs` does), and insert them `paused` or `proposal_ready`, or
  delete them within a minute: the stranded-run sweep re-queues old `queued` runs, which is paid.

## Dev server breaks

- **Every page 500s after `pnpm --filter @buildos/web check`** (`ENOENT … proxy+layout.server.ts`):
  `svelte-kit sync` deletes generated files a running `vite dev` needs. Fix:
  `touch apps/web/vite.config.ts` (Vite restarts in place). Don't kill someone else's dev server.
  The restart can itself crash Vite (`TypeError: Cannot read properties of undefined (reading
'nodes')` in kit's `sync.js`, process exits) when a file changes mid-restart. It took down two
  dev servers on 2026-12-03. After touching, check the port still answers
  (`curl -s -o /dev/null -w '%{http_code}' localhost:<port>/`); if it died and was yours, start it
  again, and if it was another session's, say so instead of restarting it.
- **A route added while the dev server runs** fails in the browser with "loader is not a
  function" (server render 200, then the error page). Same fix.
- **Removing a route module while editing its sibling can stop Vite** (2026-12-14). Kit's
  watcher tried to read the deleted `docs/+page.server.ts` during a sync and exited with
  `ENOENT`. Restart your own server to regenerate the route list.
- **Page renders but never hydrates after a restart** (`/@fs/…/buildos-vite-cache/<old pid>/deps/…?v=…`
  returns 403/503): `cacheDir` in `apps/web/vite.config.ts` is per process, but the `?v=` hash is
  not, so the browser keeps cached modules pointing at a dead folder. Hard reload doesn't help.
  Start a server on a fresh port:
  `cd apps/web && NODE_OPTIONS='--max-http-header-size=65536' pnpm exec vite dev --port 5190 --strictPort`.
- **HTTP 431 on localhost**: other apps' localhost cookies make headers too big. Use the header
  flag above, or `--host 127.0.0.1` and open `http://127.0.0.1:PORT` (separate cookie jar).
- Ports 5173/5174 are often other projects. Use 5190 or higher with `--strictPort`.
- Dev servers bind IPv6: `curl 127.0.0.1:5173` can return 000 while the server runs. Use `localhost`.
- "does not provide an export named X" usually means stale `packages/*/dist` from a long-running
  `tsup --watch`. Restart `pnpm dev`.
- App type checks read package types from `packages/*/dist`, not `src`. After adding a parameter
  or export to `shared-types` or `shared-agent-ops`, run `pnpm --filter <package> build` before
  the worker `typecheck` or the web `check`, or they report "property does not exist" on code
  that is correct (2026-12-04: three false errors in the web check).
- The BuildOS Test account is connected to DJ's real Google calendar (since 2026-09-24, for the
  battery's calendar case). Any calendar read or calendar chat as that account returns his real
  personal events. Keep that output out of docs, trackers, commits and saved logs.
- `test-gate` refuses the whole shell command, not just the test part. Write files in a separate
  step, then run the test alone.

## What you can't verify locally

- **Google Calendar events**: the multi-calendar connection env vars are not set locally, so
  `/api/calendar/dashboard?meta=1` returns `connections: null`. Use fixture data locally and look
  on production after deploy.
- **macOS `~/Documents`** is unreadable from an agent terminal (privacy prompt). Ask for the file
  to be dropped into the repo's gitignored `tmp/` folder.

## Browser and layout checks

- **Playwright's `context.route()` turns the browser's HTTP cache off** for that context, so a
  check of ETag / 304 answers (or of what a returning visitor re-downloads) shows full 200s.
  Measure caching in a context with no routes; to keep home from starting the paid daily brief,
  open a page other than `/` (2026-12-09).
- **Two `vite build`s are comparable only if nothing else changed in between**: other sessions
  edit this shared checkout, and a formatter run mid-build changes output. When comparing file
  names across builds, find the files whose code really changed before blaming the build
  (`apps/web/vite.config.ts` `stableKitChunks` keeps names stable across unchanged rebuilds).

- **`replaceState` on first load throws** "Cannot call replaceState(...) before router is
  initialized" from an `$effect`, `onMount` or even `afterNavigate`: the router starts after
  components mount. To tidy query params on arrival, act on `window.location` right away and
  retry the `replaceState` on a short timer (`tidyCalendarParams` in
  `ProjectWorkspaceOptionsMenu.svelte`).
- **Headless Chromium "Page crashed"** when one tab navigates twice on the dev server: the
  unbundled dev build is heavy. Open a fresh tab per step and launch with
  `--js-flags=--max-old-space-size=4096` (`apps/web/scripts/project-calendar-e2e.mjs`).

- **Opening home (the bare address, signed in) starts today's daily brief** for the signed-in
  account, once per day (`ensure-today-brief.ts`): a real model call. Browser checks as the test
  account trigger it on the first visit of the day (seen 2026-12-06).
- **The bare address is two screens.** Signed in it is the app (`workspace/AppHome.svelte`),
  signed out the marketing homepage (`landing/PublicHome.svelte`); `routes/+page.server.ts`
  decides and `routes/+page.ts` imports only the one shown. Two traps (2026-12-07):
    - A link meant for someone who may be signed out (an email, a notification, an old
      bookmark) must not point at `/`: they would get the marketing page. Use `APP_ENTRY_PATH`
      (`/projects`), which asks them to sign in and then lands on home. Links that carry an app
      parameter (`/?open=task:<id>`, `?briefDate=`) are fine: the page sends a signed-out
      visitor to sign in for those (`isAppHomeLink` in `$lib/config/app-home.ts`).
    - SvelteKit's `reroute` hook cannot do this split: the browser remembers its answer per
      address for the whole visit, so signing in or out would keep the wrong screen.
- **Homepage walkthrough pictures** (`static/home/tour/*.webp`) are retaken with
  `node apps/web/scripts/home-tour-shots.mjs --base http://localhost:<port>` (free: no sign-in,
  sample data). It draws the real home screen, so retake them after the home screen, the top
  bar or the project card changes, and paste the click targets it prints into
  `HomeSoloTour.svelte`.

- **A "Welcome to BuildOS" window covers the page for the test accounts** (seen 2026-12-03), so
  role lookups behind it time out (it makes the rest of the page inert). Click "I'll do this
  later" after each `goto` (`apps/web/scripts/project-team-e2e.mjs` does).

- Claude in Chrome cannot open claude.ai Settings, Customize or Plugins pages (blocked under any
  site setting), so connector screenshots there must be taken by hand. Its `save_to_disk`
  screenshots top out around 1568 px wide; a zoomed-out site gives small shots. Refresh steps for
  the /integrations walkthrough: `apps/web/scripts/connect-screens/README.md`.
- `resize_window` in Chrome automation changes nothing after the first call, and the user's
  Chrome may be zoomed (a 1024px iframe can measure 1023.x and miss `lg`; use 1026).
- The app sends `X-Frame-Options: DENY`, so normal iframes fail. For static layout at fixed
  widths: `fetch()` the page's HTML, add `<base href="http://localhost:PORT/">`, load it into
  same-origin `srcdoc` iframes, measure with `getBoundingClientRect` / `matchMedia`. These never
  hydrate.
- For a live, hydrated phone or wide layout: inject a temporary button whose click calls
  `window.open('/projects', 'zz', 'popup,width=400,height=860')` (the click counts as a user
  gesture), then drive the popup from the opener. Chrome may open it wider than asked; check
  `matchMedia('(min-width:640px)')` before trusting a scan. Remove the button afterwards.
- Most reliable phone check: headless Playwright Chromium with `devices['iPhone 14']` against
  local Vite, signing in the test account inside the script (password never in chat). On a
  memory-tight laptop, one route per browser launch.
- For touch layout comparisons, keep screenshots within the emulated viewport. In Chromium,
  `locator.screenshot()` on a taller element switched `(pointer: coarse)` to `(pointer: fine)`
  for subsequent measurements. A viewport-sized `page.screenshot({ clip })` preserved touch sizing.
- Local dev in the automation browser may not be signed in, and agents can't type passwords. To
  see signed-in components, add a temporary `apps/web/src/routes/design-system/zz-*/+page.svelte`
  that renders them with a mock user, then delete it.
- JavaScript tool output containing `=` or `?query` can be blocked as cookie data; replace those
  characters before returning. Long loops time out after ~45 s: run them async in the page and
  poll a `window` variable.
- Computer-tool click coordinates = CSS px × (screenshot width ÷ `innerWidth`). Read positions
  with `getBoundingClientRect`; don't eyeball screenshots.
- /projects tiles: the first coordinate click after navigation only opens the hover card. Click
  the anchor from JS, or click twice.
- Two recurring phone bugs: a scoped `<style>` class setting `display` beats Tailwind
  `hidden`/`sm:` utilities on the same element; a `flex flex-wrap` row whose text child is
  `flex-1` never wraps (use `flex-[1_1_14rem]`).
- Server timing: wrap reads in `locals.serverTiming.measure('name', fn)`; the dev log prints a
  `[Perf] GET … slow:` line with each span.
- Headless browsers get dropped by PostHog as bots: set a real user agent and hide
  `navigator.webdriver` when testing analytics.
- Blocking analytics in a Playwright check: match the hostname, not the whole URL. A route on
  `/posthog/` also blocks the dev server's own `posthog-js` module, and every signed-in page
  then shows "500 Updating BuildOS" (2026-12-09).

## SvelteKit and Svelte

- Vitest: `beforeEach(() => mock.mockReset())` returns the mock, and Vitest runs a returned
  function as teardown. A mock set to reject then fails the test after it ends, blamed on the line
  that made the error. Use braces.
- Password sign-in can finish before hydration. With login scripts paused, pressing Enter should
  make a native `POST /api/auth/login` and return a 303 to the original destination. To check
  the JavaScript path, wait for the Show password toggle to work and expect a JSON POST instead.
- An `async` function that returns a promise waits for it. To hand SvelteKit a promise to
  stream from a load helper, box it (`{ pending: promise }`).

- `invalidate()` / `invalidateAll()` reset shallow `page.state`. On /projects that closes the
  open card and reader. Refresh the component's own data or defer the refresh until it closes
  (see `reader-task-hold.svelte.ts` in `apps/web/src/lib/components/projects/desktop/`).
  Layout-shift harness: `apps/web/src/lib/tests/layout-shift/README.md`.
- `replaceState` does not update `page.url`. Use `afterNavigate`, never an `$effect` on
  `page.url` (that loops during hydration; see `apps/web/src/lib/utils/one-time-url-params.ts`).
  To add a query param on a page that rewrites its own address (the project page does on every
  tab switch), build the new URL from `window.location.href`, not `page.url`, or you put back
  params the page already removed (`ProjectPeopleTab.svelte` `remember()`).
  On first load `afterNavigate` has no route id; read `page.route.id`.
- Route modules may export only known names or `_`-prefixed ones. svelte-check and vitest miss
  it; only `vite build` fails.
- One unpublished table in a Supabase realtime channel kills the whole channel.
- Production full-page screenshots blank out `content-visibility` sections unless overridden.

## Database and migrations

- **`pnpm db:rehearse` fails with "No route to host"** on `db.<ref>.supabase.co` when the network has
  no IPv6 (the direct database host is IPv6-only; seen 2026-12-04). `supabase db query --linked`
  can fail the same session with a 403 `database_write` login-role error. Neither is the migration's
  fault: leave it unapplied, say so, and rehearse from a network with IPv6.
- **The 403 `database_write` (and `projects_read`) error is the CLI's token, not the network.**
  Inside the repo the CLI takes `SUPABASE_ACCESS_TOKEN` from the root `.env.local` ahead of the
  keychain (`supabase projects list --debug` says "Using access token from env var"), so
  `supabase login` changes nothing there. When a token is replaced, update that line too (it was
  updated 2026-12-05; the old keychain entry and `~/.supabase/access-token` file were removed).
- If `supabase db query --linked` reports `failed to parse environment file: .env`, run it
  from a temporary directory with the repo's `project-ref`, `linked-project.json`, and
  `pooler-url` copied into its `supabase/.temp/`. Pass the SQL file by absolute path. For
  ledger repair, also copy the applied file into the temporary `supabase/migrations/`.
- The Supabase CLI can load the repo's `.env.local` token ahead of a saved `--profile`.
  If the migration profile still reports `database_write` missing, run the CLI from outside
  the repo with `--workdir /absolute/path/to/buildos-platform` and an absolute SQL file path.
- `LegacyDbConfigLoadError: failed to parse environment file: .env` from any `supabase` command
  means a line in the repo-root `.env` has no `KEY=` (2026-12-02: a bare `sbp_` token, now
  `SUPABASE_MIGRATIONS_ACCESS_TOKEN`). `--workdir`
  pointing at the repo still reads it. Work around it from a scratch folder holding only
  `supabase/.temp/*` (and `supabase/migrations/<file>` for `migration repair`), with
  `--workdir <scratch>`; tell DJ the line needs a name.
- Task and milestone dates without a time are plain dates: `onto_tasks.due_date` / `start_date`
  and `onto_milestones.due_date` (2026-12-03) hold the day; `due_at` / `start_at` still hold the
  setter's end-of-day / midnight instant. A query that lists columns must include the plain date
  next to the instant, and "overdue" for a plain date means its day has ended in the viewer's
  zone (`isPastDue` in shared-agent-ops civil-date, `onto_is_past_due` in SQL). A trigger fills
  the plain date for writers that only send the instant; RPC payloads may send it explicitly.
- Project links (`onto_edges`): read them through `interpretLink` / `isHomeLink`
  (`packages/shared-agent-ops/src/ontology/link-meaning.ts`), never by one `rel` name. The
  2026-12-03 cleanup renamed old names, but writers still differ (`references` vs
  `task_has_document`). A request that changes one kind of parent passes
  `onlyReplaceKinds`; without it a replace plan deletes every other parent link.
  Since 20261203170000: a semantic replace keeps links whose other end is soft-deleted, and a
  BEFORE INSERT trigger keeps one link per task/doc pair (`task_has_document` wins; a
  `references` insert for that pair returns no row).
  The database rejects any relationship plan edge (desired or expected) naming a soft-deleted
  item, so planners re-send live parents only.
- Never modify a committed migration file, even an unapplied one:
  `scripts/database/check-migration-ledger.mjs` fails the push. If an edit already shipped, leave
  it; reverting is another modification and fails again. Add a new file instead.
- `pnpm db:rehearse` runs as a local superuser, so it misses prod permission errors (a function
  `SET hnsw.ef_search` clause passed rehearsal and failed in prod with 42501; use
  `PERFORM set_config(…, true)` in the body). Dry-run in prod first: copy the file, swap the final
  `COMMIT;` for `ROLLBACK;`, run it. Details: `scripts/migration-rehearsal/README.md`.
- `supabase db query --linked -f file | tail` returns tail's exit code. Never chain
  `&& supabase migration repair` after a pipe: grep the output for `ERROR` first. A failed apply
  recorded as applied is undone with `supabase migration repair --status reverted <v> --linked`.
- `db:rehearse` is schema-only: check SQL must seed its own vocabulary rows.
- In a check file, a `pg_temp` helper called after `SET LOCAL ROLE authenticated` fails with
  `permission denied for function`: new functions go to no one by default. `GRANT EXECUTE` on the
  helper to the roles the check switches to.
- `pnpm db:rehearse` fails with `pg_dump … No route to host` when the network has no IPv6 route
  (the direct database host is IPv6 only) and the 24 h snapshot has expired. Reuse the saved
  one with `--max-age-hours 72`; the first line of output lists which newer migrations it lacks.
  The production dry run (final `COMMIT` swapped for `ROLLBACK`) is then the proof that counts.
- `supabase db query --linked` can answer `502 Bad gateway` for a minute (Supabase's API, not the
  database). Wait and retry. If the 502 came from the query step of a real apply, check what
  exists before running the file again: it may have run.
- `supabase db query -f` with several statements prints only the last result. One SELECT per file.
- **A test chat whose card was clicked cannot be deleted with the admin client** (2026-12-16).
  The click's ledger rows in `chat_turn_effects` are protected, so `admin.from('chat_sessions')
.delete()` fails (`agentic_chat_active_effect_cannot_be_deleted`) and the chat stays. Delete it
  as its owner through `DELETE /api/chat/sessions/<id>` (the app's own delete). A seeded turn
  needs `finished_at` too. `apps/web/scripts/artifact-card-e2e.mjs` does both;
  `document-changes-card-e2e.mjs` still uses the admin delete and has left 8 test chats behind.
- Browser console after restarting the dev server in one session: a `lifecycle_outside_component`
  error from the root layout, with two different `buildos-vite-cache/<n>` folders in the stack, is
  the old tab mixing two copies of the Svelte runtime. Reload the tab on the fresh server before
  believing it. Read the console with a narrow pattern and a small limit: one such error is
  thousands of lines.
- Code that ships before its migration: a signed-in client's INSERT into a table that is not
  there yet comes back as an error with no `code` and no message (`{}`), while a SELECT on the
  same table gives `42P01` and a missing function gives `PGRST202`. Probe with a read before
  the first write (see `applyTidy` in `tidy-store.ts`); unit fakes should return `{}` too.
- The disposable rehearsal creates a bare `service_role`. In rollback-only fixtures that exercise it,
  use `ALTER ROLE service_role BYPASSRLS` inside the transaction to match hosted permissions.
- PostgREST: `update` + `.or()` + `.select()` returns 42703, and an `or` filter applies to the
  rows an UPDATE returns. Use `count: 'exact'`, or two plain updates.
- Revoking `anon` does nothing while `PUBLIC` holds EXECUTE. `upsert_legacy_entity_mapping`
  (called by invoker triggers) must stay granted to `authenticated`.
- `onto_projects.created_by` is an actor id, not a user id. Join through actors.
- A 500 with PGRST116 on a doc/task read is usually RLS correctly hiding a record from a
  non-member; check `onto_project_members` first. Cleanup after a soft delete needs the service
  client (the owner's client can't see deleted rows).
- `supabase migration list --linked` shows ~250 local-only files: known unrecorded history.
  Check `pg_proc` / `to_regclass` to tell "applied but unrecorded" from "not applied".
- The `libri` schema in generated types breaks parsers that assume only `public`.
- Type generation from the CLI needs `SUPABASE_ACCESS_TOKEN`. Never hand-edit
  `database.types.ts` beyond what regeneration would produce.

- **An archived document has `state_key = 'archived'`, and `archived_at` can be empty.** The
  archive function sets only the state. Code that tests `archived_at` alone sees an archived
  document as live (2026-12-03: the document changes card's Undo left archived documents
  archived until a live check caught it). Test both.
- Archiving a document takes it out of the project's document tree, and restoring it does not
  put it back: it comes back loose. To undo an archive, note its folder and position first and
  re-add it after the restore (`document-changes.store.ts`).
- A fixture `chat_turn_runs` row needs `execution_generation` of 1 or more, or the card click's
  ledger insert fails a check constraint and the click answers "Could not record your choice".

- **Jobs your local server queues run on production code.** Local dev writes the production
  `queue_jobs`, and the Railway worker picks them up within seconds and calls the _deployed_ web
  webhook, so a new job field your branch adds is ignored and old behavior runs. A fixture's jobs
  can be gone (processed) before the script inspects them. Calendar sync jobs also compare
  `eventUpdatedAt`: write any event change (props markers included) before queuing, or the job
  looks stale and re-queues an upsert (`task-calendar-removal.ts`, found 2026-12-04).
- **Queue dedup keys cover running jobs too.** `queue_jobs_dedup_key_active_idx` is unique over
  `status IN ('pending','processing')`, so a job that re-queues itself (defer, "items arrived
  mid-run") with its own dedup key gets its own running row back and nothing is scheduled. Give the
  follow-up a distinct key, e.g. `link_filer:<project>:after:<job id>`
  (`apps/worker/src/workers/link-filer/linkFilerWorker.ts`). Inserts that land while a run is
  processing are swallowed the same way: check for rows newer than the run's read at the end.
- **The link filer is on for everyone** (since 2026-12-04, `public.link_filer_enabled_for`): about
  2 minutes after a task, plan or milestone lands without a home, it may file it and post a note
  into the chat that made it. Both test accounts have it switched off (`feature_flags` row
  `link_filer` enabled = false) so chat e2e stays deterministic; `apps/worker/scripts/link-filer-eval/e2e-free.ts`
  turns it on for its own run and restores it.
- **`onto_project_logs.change_source` has a CHECK list** (`chat`, `form`, `brain_dump`, `api`,
  `agent_call`, `link_filer`). A new writer needs a migration, and the activity labels in
  `what-changed.service.ts`, `activity-timeline.service.ts` and `log-agent-attribution.ts`.

## Dependencies and lockfile

- Running pnpm in a temporary copy with symlinks to the shared `node_modules` can clear
  the shared dependency links during automatic install (2026-12-14). Run pnpm from the
  original workspace and pass the temporary package directory to Vitest with `--root`.
- Any dependency change re-resolves `pnpm-lock.yaml` and flips the `vitest:` link of the
  `@vitest/coverage-v8` and `@vitest/ui` snapshots to the vite 7 instance. Run
  `pnpm install --lockfile-only`, restore those two lines from HEAD, then
  `pnpm install --frozen-lockfile`. `git diff -- pnpm-lock.yaml | grep vitest` should print nothing.
- The five CodeMirror packages with no direct import in web (`autocomplete`, `lang-css`,
  `lang-html`, `lang-javascript`, `lint`) are direct dependencies on purpose (Vite `dedupe` +
  `optimizeDeps.include`). Don't remove them as unused.
- `@googleapis/calendar` is pinned to 16.0.0: newer versions need `google-auth-library` 11.
  Upgrade both together or neither.
- HTML sanitizing has two engines behind one policy (`apps/web/src/lib/utils/html-sanitizer/`):
  sanitize-html on the server, DOMPurify in the browser, chosen by the `imports` map in
  `apps/web/package.json`. Vitest always resolves the server engine. After changing a policy or
  the browser engine, run `node apps/web/scripts/html-sanitizer-browser-check.mjs --run` (free).
  Code rewrites sanitized HTML with string operations afterwards, so grep for those before
  swapping an engine.
- `date-fns` and `date-fns-tz` must stay in `ssr.noExternal` for production builds (cold start
  cost otherwise).
- `packages/twilio-service` calls Twilio's REST API with `fetch` (no SDK). A real send and a
  signed webhook have not been exercised.
- People filters (`readKnowledgeConnections`) read three more database functions first
  (`knowledge_orgs_matching`, `knowledge_org_tree`, `knowledge_org_people`) whenever a company,
  bridge or "connected to" filter is sent. A test fake that answers every `rpc` the same way, or
  counts calls, needs them answered `{ code: 'PGRST202' }` ("not in this database"), which keeps
  the old one-call path.
- `apps/worker/scripts/*.ts` (tsx) import shared packages from their built `dist/`, not `src/`.
  Rebuild the package (`pnpm exec tsup` in it) before a paid run that exercises a `src` change,
  and grep `dist/` for a string from the edit. Worker Vitest reads source for aliased packages,
  but it loads `@buildos/smart-llm` from `dist/`. After editing that package, run
  `pnpm --filter @buildos/smart-llm build` before worker tests or new exports can be undefined.
- `apps/worker/scripts/*.ts` compile as CommonJS: no top-level `await` (wrap in `main()`), and
  `@playwright/test` is a web dependency (load it with `createRequire` from
  `apps/web/package.json`; `apps/worker/scripts/audit-decision-e2e.ts` does).
- A fixture `project_suggestions` row needs a parent (`run_id` or `freshness_scan_id`, check
  `project_suggestions_parent_check`): insert a `project_loop_runs` row with `status:
'completed'` (never `queued`, which a worker picks up). The Inbox lists only what
  `syncInboxItemForProjectCleanup` indexed, so call it after inserting, as the audit does.
- Unit tests that hand-build `LoopOperation` args can encode a bug the answer check would catch:
  `verifyProjectSuggestionIntegrity` drops any operation without `args.project_id`
  (OPERATION_PROJECT_MISMATCH). Run new operation shapes through the real check once (the audit
  decision e2e found date, block and goal answers all dropped this way, 2026-12-03).
- `packages/shared-agent-ops` builds one bundle per entry point (`splitting: false`), so a class
  exported from one entry (`doc-tree-plan.apply`) and thrown by another (`doc-tree-plan.store`)
  is two different classes in `dist/`: `instanceof` across entry points is always false in
  production while Vitest (which reads `src`) passes. Recognize such errors by a field on the
  error (`docTreeErrorCode(error)`), and prove it against `dist/` with a small node script.
- Never run repo scripts with guessed flags: `scripts/labelFilePaths.ts` has no `--help`, and any
  run without `--changed` rewrites path comments repo-wide.

## Deploy and environment

- A Vercel env change does not reach running functions until a redeploy. Run `vercel env` from
  the repo root, not `apps/web/` (wrong project).
- Vercel's root directory is `apps/web`, so crons belong in `apps/web/vercel.json`.
- The database API returns at most 1,000 rows per request and does not say when it cut the
  result. A worker read that grows with users (a scheduler scan, a long `.in()` list) must go
  through `readAllPages` / `readByIdChunks` in `apps/worker/src/lib/utils/readAll.ts`.
- `RAILWAY_GIT_COMMIT_SHA` exists only at runtime, not during Railway build steps.
- Production switched to `ES256` on 2026-12-03. For ordinary signed-in reads, `getClaims`
  (`auth.claims`) verifies fresh tokens locally once the public key is cached. Mutations and
  sensitive routes still use `getUser` (`auth.user`). Keep the previous `HS256` key trusted
  while web, worker, and scripts use legacy anon and service-role keys. For per-step
  `Server-Timing`, fetch a page from local dev as BuildOS Test.
  [Rotation results](../operations/SUPABASE_SIGNING_KEY_ROTATION_TASKER_2026-12-03.md#result)
- A reload of only the root layout (`invalidate('app:invites')` etc.) that answers signed out
  leaves the nav signed out over a signed-in page. `+layout.svelte` now re-checks once and logs
  `layout.unexpected_signed_out`; the server logs `hooks.safe_get_session.cookie_rejected` with
  the reason. Read both in `error_logs` before guessing at auth flaps.
- Railway project `queue-worker` has three services: `daily-brief-worker`,
  `agentic-chat-worker`, `libri-worker`. `railway status --json` lists each one's deployed commit.
  `NODE_ENV=production` comes from `railway.toml`, not service variables.

## LLM, agents and connectors

- **Adding a chat read tool has three silent traps** (found building `read_saved_text`,
  2026-12-15). (1) A tool with no branch in
  `packages/agentic-chat-runtime/src/loop/tool-payload-compaction.ts` has its result cut to about
  5,600 characters inside the same turn. (2) A read whose arguments have no `_id` key counts as
  "found nothing new" in `loop/context-gathering-ledger.ts`, and three such reads take the tools
  away mid-read: give it an evidence key. (3) The worker does not refuse a tool name it does not
  know; it drops it, and the turn dies only when the model calls it.
- **Prewarm history is adopted without comparing content.** A ready-made prompt is checked on
  tools and system prompt only. Anything admission adds to history must be added in the prewarm
  route too, or it silently disappears on a hit.
- **All AI output empty or wrong at once?** Check the OpenRouter account balance first:
  `GET https://openrouter.ai/api/v1/credits` (balance = `total_credits − total_usage`;
  `total_usage` is lifetime). The key endpoint's "limit_remaining" is only a per-key cap. A low
  balance alert runs from `apps/web/src/routes/api/cron/openrouter-balance`.
- **`pnpm agentic:prod-battery` preflight fails with Vercel `403 ... "invalidToken":true`.** The
  saved Vercel CLI login expired. Run `vercel whoami` once (it refreshes the login), then rerun
  the preflight (2026-12-16, twice in one day).
- Paid runs need approval every time (AGENTS.md). A historical cost is only valid for the same
  acting model; read `AGENTIC_CHAT_OPENROUTER_MODEL` in the env file the run reads, and measure
  the real cost as the credits delta.
- Model routing lives in code (default + fallbacks). An env `*_MODEL` pin replaces the whole
  fallback list; don't add pins to gate, worker or Railway env.
- `AbortSignal.timeout` throws `TimeoutError`, not `AbortError`. Check `job.signal.aborted` before
  classifying (the worker-timeout reason text contains "timeout").
- A degraded Project Review detector must add its kind to `skippedKinds`, or pending items of
  that kind older than 72 h get superseded.
- Most failed `project_loop_runs` aren't failures (`feature_disabled`, `Deduplicated onto…`).
- `.prompt-dumps` tool sizes are inflated; real prompts live in `chat_prompt_snapshots`.
- Jev's tool-selection cutoff of 0.3 was confirmed on 538 production receipts (2026-11-13).
  Don't raise it; cut unused tools from the surface instead.
- Don't collapse the project-create prose in
  `apps/web/src/lib/services/agentic-chat-lite/prompt/build-lite-prompt.ts` to schema-only: weak
  routed models need it.
- OpenRouter has an embeddings endpoint (`/api/v1/embeddings`).
- "MCP request failed" does not mean the write failed. Read back before retrying (ghost
  duplicates have happened).
- MCP tool descriptions come from the in-app chat catalog. Rewrite them for outside agents in
  `op-execution-gateway.external.ts` (`EXTERNAL_DESCRIPTION_REWRITES`), never in the catalog; a
  test fails when a chat-only tool name leaks. `apps/web/scripts/mcp-stress.mjs` creates records,
  which queue small paid embedding jobs: ask before running it.
- `/mcp` Reconnect keeps the old grant's `allowed_ops`; new tools need fresh consent. Saving a
  static key in the agent keys editor rotates its secret and breaks keychain-based bridges.
- Native app multipart POSTs carry no Origin header; `apps/web/src/lib/server/csrf.ts` exempts
  JWT-shaped bearer requests for that reason.

- **The live chat stream clips big tool results** (160 KiB per event, 64 KiB for a card kept for
  reloads; long strings are cut first). Anything the browser must show or fingerprint exactly
  cannot ride on a streamed card. Keep the card small and fetch the bulk by card id
  (`card_details` on the document changes card, `/api/chat/proposal-cards/[id]/details`).
- **A cheap model's draft is a suggestion, not a result.** Measured 2026-12-03 on the document
  changes card: DeepSeek V4 Flash drafts got 9 of 38 made-up question sheets wrong, and on 7 real
  questionnaires mostly returned the document unchanged (once claiming removals it never made).
  One cheap checker also waved through 2 of 26 planted mistakes. What held: two checkers from
  different model families that must quote the same passage of the source for every removed
  line, quotes verified in code, then code (not a redraft) rebuilding the document from the
  original minus only the proven lines (`document-changes-check.ts`, `document-draft-checker.ts`,
  `document-draft-repair.ts`). Even then 3 of 20 cuts on real documents were wrong, so the card
  still asks before saving.
- **"Two independent model calls" can quietly be one model.** SmartLLM adds its lane's other
  models as fallbacks to an explicit `model`, and the lanes overlap (the fast JSON lane's
  second model is the powerful lane's first). When independence matters, read the answering
  model from `onUsage` and refuse an answer from the wrong family (`document-drafter-port.ts`).
- **A long structured answer is slow and breaks.** One call asked for a verdict on 38 lines took
  over a minute and came back as unreadable JSON, twice. Ask about a dozen items per call and run
  the calls side by side.
- **A model can write its whole JSON answer twice.** Seen in production 2026-12-03 from GPT-6
  Luna served by OpenAI (not Azure): 1,962 characters, parse error at 979. Three of four draft
  checks failed that way in one chat, each was re-asked of a different model that then errored,
  and three good drafts showed "Not checked". Now: `unrepeatedJSONResponse` (smart-llm) reads one
  copy when every copy says the same thing, and the draft checkers re-ask the same model once.
  To see the shape of a parse failure without the content, read the worker log line
  `JSON parse error with <model>: { responseChars, errorPosition }`.
- Paid harnesses for this card, approval needed each run:
  `apps/worker/scripts/document-draft-check-bench.ts` (planted mistakes and real drafts through the
  check) and `apps/worker/scripts/document-changes-live.ts` (the real tool, then Save and Undo
  through a local web server; a local chat worker cannot be used, it would take real users'
  turns). Creating projects for the test account also starts a few small background jobs.
- A live scenario cannot set `onto_projects.parent_project_id` with the admin client (a trigger
  refuses it). Nest through `PUT /api/onto/projects/[id]/parent` as the signed-in test user.
- Free check of a chat card's click and Undo against the real database, no model calls:
  `node apps/web/scripts/document-changes-card-e2e.mjs --base http://localhost:<port>`.
- **Worker typecheck reads `packages/agentic-chat-runtime/dist`, worker tests read its `src`.**
  After changing an exported type or signature in that package, worker vitest passes while
  `pnpm --filter @buildos/worker run typecheck` fails with "Expected 1 arguments, but got 2".
  Run `pnpm --filter @buildos/agentic-chat-runtime run build` first (dist is gitignored).
- **Chat record cards and the prompt are dated by different code.** The prompt's task lists
  (`build-lite-prompt.ts`) and tool results use `users.timezone`. The picked-record cards
  (`context-finder/packets.ts`) cut the stored UTC text until 2026-12-14, so one prompt said
  September 30 and October 1 for the same task. When a reply shows a date one day off, check
  every block the model was given, not only the one you expect.

## Production health false alarms

- `error_logs.environment = 'development'` on worker rows comes from local runs against the prod
  database, not from Railway.
- A 404 is logged only when a same-site page asked for the file (`metadata.sameOriginReferer`);
  crawler hits on old URLs are noise. Generic 500s carry the route's real error since 2026-12-02
  (`metadata.publicMessage`, `causeCode`); older "Request failed with status 500" rows don't.
- SMS `notification_deliveries` stuck `pending` with 0 attempts: SMS is off by design unless
  `PRIVATE_SMS_SENDING_ENABLED=true` (`apps/worker/src/config/sms.ts`).
- "Failed to fetch dynamically imported module" after a deploy is recovered by a reload
  (`apps/web/src/app.html` preload handler + `apps/web/src/lib/utils/client-route-recovery.ts`).

## iOS and PWA

- A Home Screen web app added from Chrome runs standalone too. A Safari tab in Device Hub
  skips the installed layout. Compare from the Home Screen with “Open as Web App” enabled.
  Check the viewport too. On the iOS 27 iPhone 17 simulator the installed page began below
  the clock (402×812, top inset 0). A full-screen 402×874 page with a 62px inset also gets
  the fade allowance below, so the same header is 22px taller on screen.
  For a quick layout check without signing in, use `/design-system/home-shots/tour?frame=project&phone=1`
  in a fresh mobile Chromium context, set `.tour-shot.phone` to `height: 100dvh`, add
  `pwa-installed` to the body and set CDP `Emulation.setSafeAreaInsetsOverride` to
  `{ insets: { top: 62, bottom: 34 } }` at 402×874. This checks spacing, not the iOS fade.
- A safe area change can resize just the dock's padding without a window resize. Observe the
  border box when publishing `--projects-dock-height`. The default content box left a stale
  113px reserved for an 83px dock when the bottom inset went from 34px to zero.
- iOS 26/27 fades the top of every home-screen app (Apple behavior, not a BuildOS bug): the clock
  area plus ~30pt below it. An opaque fixed strip at the top did NOT remove it on an iPhone 16 Pro
  (iOS 27.2.1). Anything that pads for `safe-area-inset-top` must also add `var(--ios-top-fade)`
  (`apps/web/src/lib/styles/pwa.css`) so its content sits below the fade.
- VP9 alpha video renders as a black square on iOS. Use HEVC-alpha `.mov`.
- An installed app keeps the start address it was installed with. Apps added while home was
  `/today` or `/projects` open `/today?source=pwa` or `/projects?source=pwa` forever, so
  `static/sw.js` still treats those as launches (`OLD_START_PATHS`) and both addresses forward
  home. If home moves again, add the old address to that list instead of dropping it, and
  change `APP_HOME_PATH` (`apps/web/src/lib/config/app-home.ts`), `HOME_PATH` in `sw.js` and
  `start_url` in `site.webmanifest` together.
- Home (`/`) is the app or the marketing page depending on who is signed in. The service
  worker tells them apart by the `x-buildos-home: app` response header, and only ever saves the
  app as the launch screen. A launch with nothing saved goes through `/projects` (sign-in
  check) instead of straight to `/`.
- The installed app first lays a page out full screen (`innerHeight` 874 on a 402×874 phone),
  then ~300 ms later shrinks it from the top to sit under the status bar (812). Anything centered
  in the page drops by half the status bar mid-launch. The launch screen in `static/sw.js` pins a
  screen-tall stage to the bottom edge instead, since the bottom never moves.
- iOS saves ONE splash image when the app is added (light or dark, whichever the phone was in).
  Installed in light mode, it shows the light splash forever, even in dark mode. Re-adding the app
  is the only fix.
- You can film real launches of the installed app in the iOS simulator (Xcode 27 calls it
  "Device Hub"). `xcrun simctl` (with `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`)
  opens URLs and records video. Accessibility `AXPress` on Device Hub's window reaches iOS buttons
  (Safari's Page Menu, the home-screen icons, the page-dots slider's `AXIncrement` for page 2).
  Plain clicks work once Device Hub is frontmost. Add to Home Screen is Page Menu → Share → View
  More → Add to Home Screen → Add. The terminal process already has Accessibility trust.
