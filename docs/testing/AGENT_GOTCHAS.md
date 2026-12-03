<!-- docs/testing/AGENT_GOTCHAS.md -->

# Agent gotchas

> Last updated: 2026-12-02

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
- The test account can be at the limit of three active agent runs (2026-12-02: three
  `proposal_ready` runs from September with no project). A fixture `agent_runs` insert for it then
  fails with `agent_run_limit_exceeded`. Give fixture runs to the second test account
  (`apps/web/scripts/live-work-e2e.mjs` does), and insert them `paused` or `proposal_ready`, or
  delete them within a minute: the stranded-run sweep re-queues old `queued` runs, which is paid.

## Dev server breaks

- **Every page 500s after `pnpm --filter @buildos/web check`** (`ENOENT … proxy+layout.server.ts`):
  `svelte-kit sync` deletes generated files a running `vite dev` needs. Fix:
  `touch apps/web/vite.config.ts` (Vite restarts in place). Don't kill someone else's dev server.
- **A route added while the dev server runs** fails in the browser with "loader is not a
  function" (server render 200, then the error page). Same fix.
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
- `test-gate` refuses the whole shell command, not just the test part. Write files in a separate
  step, then run the test alone.

## What you can't verify locally

- **Google Calendar events**: the multi-calendar connection env vars are not set locally, so
  `/api/calendar/dashboard?meta=1` returns `connections: null`. Use fixture data locally and look
  on production after deploy.
- **macOS `~/Documents`** is unreadable from an agent terminal (privacy prompt). Ask for the file
  to be dropped into the repo's gitignored `tmp/` folder.

## Browser and layout checks

- **`replaceState` on first load throws** "Cannot call replaceState(...) before router is
  initialized" from an `$effect`, `onMount` or even `afterNavigate`: the router starts after
  components mount. To tidy query params on arrival, act on `window.location` right away and
  retry the `replaceState` on a short timer (`tidyCalendarParams` in
  `ProjectWorkspaceOptionsMenu.svelte`).
- **Headless Chromium "Page crashed"** when one tab navigates twice on the dev server: the
  unbundled dev build is heavy. Open a fresh tab per step and launch with
  `--js-flags=--max-old-space-size=4096` (`apps/web/scripts/project-calendar-e2e.mjs`).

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

## SvelteKit and Svelte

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

## Dependencies and lockfile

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
  and grep `dist/` for a string from the edit. Vitest reads `src`, so tests pass while the script
  runs old code.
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
- Railway project `queue-worker` has three services: `daily-brief-worker`,
  `agentic-chat-worker`, `libri-worker`. `railway status --json` lists each one's deployed commit.
  `NODE_ENV=production` comes from `railway.toml`, not service variables.

## LLM, agents and connectors

- **All AI output empty or wrong at once?** Check the OpenRouter account balance first:
  `GET https://openrouter.ai/api/v1/credits` (balance = `total_credits − total_usage`;
  `total_usage` is lifetime). The key endpoint's "limit_remaining" is only a per-key cap. A low
  balance alert runs from `apps/web/src/routes/api/cron/openrouter-balance`.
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
- `/mcp` Reconnect keeps the old grant's `allowed_ops`; new tools need fresh consent. Saving a
  static key in the agent keys editor rotates its secret and breaks keychain-based bridges.
- Native app multipart POSTs carry no Origin header; `apps/web/src/lib/server/csrf.ts` exempts
  JWT-shaped bearer requests for that reason.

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

- iOS 26/27 fades the top of every home-screen app (Apple behavior, not a BuildOS bug): the clock
  area plus ~30pt below it. An opaque fixed strip at the top did NOT remove it on an iPhone 16 Pro
  (iOS 27.2.1). Anything that pads for `safe-area-inset-top` must also add `var(--ios-top-fade)`
  (`apps/web/src/lib/styles/pwa.css`) so its content sits below the fade.
- VP9 alpha video renders as a black square on iOS. Use HEVC-alpha `.mov`.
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
