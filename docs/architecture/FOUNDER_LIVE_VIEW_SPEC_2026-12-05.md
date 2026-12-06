<!-- docs/architecture/FOUNDER_LIVE_VIEW_SPEC_2026-12-05.md -->

# Founder live view: spec (2026-12-05)

Status: proposal, nothing built. Owner: DJ. Route: `/admin/live`.

## 1. What it is

One admin-only page that answers "what is BuildOS doing right now, and is anything wrong?"
across every user. It shows what is running now (chats replying, agent runs, outside agents
like Claude Code, project reviews, background jobs), what is coming up, what happened in the
last hour and today (counts, failures, spend), and whether each of the three Railway workers
is healthy. Every line is clickable and zooms in: system, then one person, then one project,
then one run, job or session. By default you see counts, kinds, timings, costs and status,
never what people wrote. Seeing content (prompts, document text, what an agent said) takes an
explicit **Inspect** click, and every Inspect is logged.

```
BuildOS live                          [ Now | Last hour | Today ]   [x] Hide test accounts
+-----------------------------------------------------------------------------------------+
| ! General jobs worker: 3 jobs waiting, oldest 12 min. Nothing picked up.   [See why]    |
+-----------------------------------------------------------------------------------------+
WORKERS
  General jobs   ok    last poll 4s ago     waiting 3 (oldest 12m)   stuck 0   lag 3ms
  Chat replies   ok    replying 1 of 8      realtime ok              stuck 0   lag 5ms
  Libri          ok    uploads waiting 0                                       lag 2ms

RIGHT NOW (6)                                            who           where          for
  Chat reply        replying                             Maria Lopez   Launch plan    0:14  >
  Agent run         working, step 4      $0.04 so far    Sam Ortiz     Q1 Roadmap     3m    >
  Claude Code       working, 41 calls                    DJ            BuildOS        22m   >
  Project Review    running                              (automatic)   Garden Club    1m    >
  Search index      12 items                             5 people      4 projects     now   >
  In a project      here                                 Phil Chen     The Cadre      now   >

COMING UP (next 24h)
  07:00  Daily briefs            31 people                                               >
  08:30  Scheduled job, weekly   Sam Ortiz    Q1 Roadmap                                 >

LAST HOUR            TODAY                     SPEND TODAY
  Chat replies  12     Chat replies  48          $1.84   (usual day $1.20)   top: Sam $0.61
  Agent runs     1     Agent runs     3          by kind: chat $1.10, briefs $0.40, ...
  Outside calls 140    Failures       3  (2 text messages, 1 search index)          [list]
  Jobs by kind: Search index 210, Doc mentions 40, Task details 12, ...  [all kinds]
```

The red strip only appears when an alert is open (section 6). Sorting: anything stuck or
failed first, then working, then waiting.

## 2. Zoom levels

| Level       | Opens from       | URL                         | Shows                                             |
| ----------- | ---------------- | --------------------------- | ------------------------------------------------- |
| System      | admin sidebar    | `/admin/live`               | the screen above                                  |
| One person  | any name         | `/admin/live/user/<id>`     | their live work, today, spend, failures           |
| One project | any project name | `/admin/live/project/<id>`  | the per-user project panel, as a teammate sees it |
| One item    | any row's `>`    | side panel on the same page | timings, cost, status; content behind Inspect     |

### One person

```
< BuildOS live / Sam Ortiz  (sam@example.com)   Pro, joined Oct 2   7 projects
  Spend today $0.61 (7-day avg $0.20)   Chats today 9   Failures today 1

RIGHT NOW
  Agent run      working, step 4    $0.04    Q1 Roadmap      3m   >
TODAY
  09:12  Chat reply       done      6s   $0.02   Q1 Roadmap        >
  08:30  Scheduled job    done     2m    $0.11   Q1 Roadmap        >
  08:02  Text message     FAILED                 (no project)      >
COMING UP
  Mon 08:30  Scheduled job, weekly   Q1 Roadmap
[ Profile in /admin/users ]   [ Chats in /admin/chat/sessions (logged) ]
```

### One project

Reuses `ProjectLiveWork` rows exactly as a teammate (not owner) sees them: one plain line per
person or agent, no labels, no prompts. Change lines are counts only ("Phil changed 3
tasks"); the item titles are behind Inspect.

```
< BuildOS live / Garden Club   owner Ana Ruiz, 3 members
RIGHT NOW     Project Review running 1m          Ana's Claude Code working
LAST HOUR     Ana changed 3 tasks    BuildOS assistant created 1 document
REVIEWS (7d)  Dec 4  4 suggestions   Dec 1  0 suggestions
COMING UP     Fri 09:00  Scheduled job, weekly (Ana)
```

### One item (side panel)

```
Agent run  Sam Ortiz / Q1 Roadmap                                  status: working
  started 09:40 by schedule    step 4    last heartbeat 6s ago    cost $0.04    model x
  ----------------------------------------------------------------------------
  The run's instructions, steps and results are Sam's private content.
  [ Inspect (logged) ]   reason: ( debugging a failure ) ( user asked for help ) ( other )
```

After Inspect, the panel shows the same view the owner sees, read-only (no Stop, no approve):

| Item           | Content view reused                                  | Change needed                                                                                         |
| -------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Agent run      | `AgentRunModalContent.svelte`                        | read-only prop; data from the admin inspect API instead of `/api/agent-runs/[id]` (owner-only today)  |
| Chat reply     | `/admin/chat/sessions?session=<id>`                  | none: it already logs every read (`logAdminChatContentAccess`)                                        |
| Outside agent  | `AgentSessionView.svelte`                            | a data-source prop; admin loader path that skips the "own agent + member" check in `loadAgentSession` |
| Scheduled job  | read-only summary (schedule, last run, error)        | small new panel; no editor                                                                            |
| Background job | job row: kind, status, attempts, timings, error code | error message and metadata behind Inspect                                                             |
| Project Review | counts and timings                                   | suggestions behind Inspect                                                                            |

## 3. Data sources

"Existing" means the per-user live view already reads it the same way; the founder view only
drops the "projects I am on" filter and starts from active rows instead.

| Panel                     | Reads                                                                                                                                                          | Existing or new                                                                |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Right now: chats          | `chat_turn_runs` status queued/running, last 30 min                                                                                                            | existing query, unscoped                                                       |
| Right now: agent runs     | `agent_runs` active statuses, depth 0, + `last_heartbeat_at`                                                                                                   | existing, unscoped                                                             |
| Right now: reviews        | `project_loop_runs`, `project_audits` running, last 30 min                                                                                                     | existing, unscoped                                                             |
| Right now: outside agents | `external_agent_callers` used in last hour, `agent_call_tool_executions` last 2 min, `agent.status.report`                                                     | existing, unscoped; needs new index                                            |
| Right now: background     | `queue_jobs` processing, named by `BACKGROUND_WORK` catalog (all kinds, including plumbing)                                                                    | existing query; founder sees `hidden` kinds too                                |
| Right now: people         | `onto_project_member_visits` last 70s                                                                                                                          | existing, unscoped                                                             |
| Coming up                 | `agent_operatives` next 24h (`idx_agent_operatives_due`), `queue_jobs` pending with future `scheduled_for` (briefs)                                            | first existing, second new                                                     |
| Last hour / today counts  | `queue_jobs`, `agent_runs`, `chat_turn_runs`, `agent_call_tool_executions` grouped by kind and status                                                          | **new RPC** `admin_live_counts(p_since)`                                       |
| Spend                     | `llm_usage_logs.total_cost_usd` grouped by operation and user                                                                                                  | same RPC; the math matches `/admin/llm-usage`                                  |
| Failures                  | `queue_jobs` failed today                                                                                                                                      | existing `listFailedJobs` from `/admin/jobs` (with its "Run again" allow-list) |
| Workers                   | `GET /health` on each service: general (`PUBLIC_RAILWAY_WORKER_URL`), chat (`PRIVATE_AGENTIC_CHAT_WORKER_URL`), libri (**new env** `PRIVATE_LIBRI_WORKER_URL`) | endpoints exist; web only calls the general one today                          |
| Waiting / stuck           | `queue_jobs` pending past `scheduled_for`, processing past 45 min                                                                                              | new query, existing indexes                                                    |
| Names                     | `users` (name, email; test accounts filtered with `isTestAccountEmail` from `/admin/jobs`), `onto_projects` name                                               | existing                                                                       |

Two facts that shape the worker panel:

- `lastSuccessfulClaimAt` on `/health` is the last successful **poll**, even an empty one. So
  "not picking up jobs" is read from the database (runnable jobs waiting too long), not from
  `/health`.
- `/health` answers from whichever replica Railway routes to (chat runs 4). It shows one
  replica's view; the database backlog is the truth for the whole service.

Code shape:

| Piece              | File                                                                                                                                                                        |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Loader             | new `apps/web/src/lib/server/admin-live.service.ts`: active-first reads, then `assembleLiveWork` with a viewer that owns nothing, so every card comes out at teammate level |
| Shared row loaders | split out of `loadLiveWork` in `live-work.service.ts` (scope: "these projects" or "anything active")                                                                        |
| APIs               | `GET /api/admin/live?part=now                                                                                                                                               | counts&user=&project=`, `POST /api/admin/live/inspect` |
| Page               | `apps/web/src/routes/admin/live/` (+ `user/[id]`, `project/[id]`), reusing `LiveWorkRows.svelte` and `live-work.css`                                                        |
| Polling            | the existing `createLiveWork` store with its busy/idle cadence and pause-when-hidden                                                                                        |

## 4. Privacy

Rule: the founder sees **that** work happens, not **what** people wrote, unless he clicks
Inspect.

| Shown by default                                      | Behind Inspect (logged)                                          |
| ----------------------------------------------------- | ---------------------------------------------------------------- |
| Person's name and email (already on `/admin/users`)   | Agent run label, instructions, steps, results                    |
| Project name (see question 1)                         | Chat messages and tool results                                   |
| Kind of work (catalog label), status, start, duration | What an outside agent said it is doing, items it read or changed |
| Cost, model, step count, call count                   | Titles of tasks and documents changed or viewed                  |
| Error codes and counts                                | Error messages and job metadata (they can quote user text)       |
| Schedule times and frequency                          | Scheduled job name and instructions                              |
| Worker health                                         | Review suggestions                                               |

How Inspect works:

1. Click Inspect, optionally tap a reason chip.
2. Server checks `is_admin`, then writes a security event **before** returning content,
   blocking (if the log write fails, no content). Reuse `logSecurityEventBlocking` the same way
   `logAdminChatContentAccess` does: new event type `admin.live_content.read`, category
   `admin`, target type `agent_run | agent_session | queue_job | scheduled_job |
project_changes | project_review`, target id, target user id, row counts, reason. Ids and
   counts only, never the content.
3. Skipped when the item is DJ's own (same rule as the chat log).
4. The trail is readable on `/admin/security` (filter by event type). Retention follows the
   existing `security-events-retention` cron.
5. Fail closed: the default payload passes an `assertFounderLiveContentFree()` check (pattern:
   `assertAdminChatPassThroughContentProjected`), so a future field that carries content
   throws in tests instead of leaking.

Access: page and APIs gated by `users.is_admin`. Pages are already covered by the
`hooks.server.ts` admin gate (including `__data.json`); each `/api/admin/live*` handler checks
`is_admin` itself like `/api/admin/jobs/requeue`. All reads use the admin client, server-side
only. Responses set `cache-control: private, no-store`.

## 5. Cost and scale

Today: about 25 queue jobs an hour, about 1 agent run a day, about 7 chat replies a day,
about 400 outside-agent calls a day, about 140 projects.

| Call          | Cadence                                                    | Queries                                           | Notes                                               |
| ------------- | ---------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------- |
| `part=now`    | 15s while something runs, 60s idle, paused when tab hidden | about 10, each capped at 200 rows, all on indexes | active-first: cost follows activity, not user count |
| Worker health | inside `part=now`, cached 15s in memory                    | 3 HTTP calls, 3s timeout each, in parallel        | a dead worker shows "no answer", page still loads   |
| `part=counts` | 60s                                                        | 1 RPC (`GROUP BY` in Postgres)                    | replaces paging thousands of rows into JS           |
| Zoom pages    | same cadences                                              | same loaders, filtered by user or project         |                                                     |
| Inspect       | on click                                                   | 1 to 4 reads + 1 log write                        |                                                     |

One founder tab open all day is about 4,000 light requests, a rounding error on Vercel and
Supabase.

At about 2,000 users (assume 20x today): about 12,000 queue jobs a day and 8,000 outside
calls a day. "Right now" stays small (it only reads active rows). The counts RPC scans one
day of rows on indexes, well under a second. If it ever is not, add an hourly rollup table;
not needed now.

Indexes:

| Table                        | Index                                                                         | Status                                                                                   |
| ---------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `agent_call_tool_executions` | `(created_at desc)`                                                           | **new**: today's index starts with caller id, so "all calls in the last hour" would scan |
| `queue_jobs`                 | `(status, updated_at)`, `(completed_at) where completed`, pending-claim index | existing, enough                                                                         |
| `chat_turn_runs`             | `(status, created_at desc)`                                                   | existing                                                                                 |
| `agent_runs`                 | `(created_at desc)`                                                           | existing (table is tiny)                                                                 |
| `llm_usage_logs`             | `(created_at)`, `(user_id, created_at)`, `(operation_type, created_at)`       | existing                                                                                 |
| `onto_project_member_visits` | `(last_seen_at)`                                                              | existing                                                                                 |
| `onto_project_logs`          | `(created_at desc, changed_by)`, `(project_id, created_at desc)`              | existing                                                                                 |
| `agent_operatives`           | `(next_run_at) where schedule_enabled`                                        | existing                                                                                 |

New database objects: one index migration and one function migration
(`admin_live_counts(p_since timestamptz)`, server-only: no grant to `authenticated` or
`anon`, called with the admin client). Both rehearsed with `pnpm db:rehearse` and
`--role-probe`, applied one file at a time.

## 6. Alerts

What exists today:

| Alert                                  | Where it runs                        | Reaches DJ by                                                     |
| -------------------------------------- | ------------------------------------ | ----------------------------------------------------------------- |
| 3+ failures of one job type in an hour | worker `queueAlerts.ts`, every 5 min | error log only (`/admin/errors`), plus `ALERT_WEBHOOK_URL` if set |
| Oldest runnable job waited 15+ min     | same                                 | error log only                                                    |
| Chat replies backing up                | same                                 | **email** (`operations-alert-email.ts`, to dj@build-os.com)       |
| OpenRouter balance under $2            | Vercel cron, 15 min                  | email                                                             |
| New signup                             | web webhook                          | email                                                             |
| Dead chat turns                        | Vercel cron, every minute            | fixes them, logs to `cron_logs`                                   |
| Stranded agent runs                    | worker `agentRunStrandedSweep.ts`    | fixes them, no message                                            |

Gaps: the backlog alarm runs **inside** the general worker, so a dead worker cannot report
itself; failure and backlog alarms never email; nothing watches spend spikes or the libri
worker.

New: one Vercel cron, `/api/cron/founder-watch`, every 5 min, outside Railway. Emails through
`sendOperationsAlertEmailOnce` (already sends exactly once per id); id = code + hour, so a
lasting problem emails once an hour. Every open alert also shows as the red strip on the page.

| Alert               | Fires when                                                                                                            | Default                             |
| ------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Worker down         | a service's `/health` fails or says unhealthy twice in a row                                                          | 2 checks (10 min)                   |
| Not picking up jobs | runnable jobs waiting longer than the limit                                                                           | 10 min (chat: 2 min, existing rule) |
| Stuck work          | job processing over 45 min; agent run with no heartbeat for 15 min after the sweep; chat turns parked by the database | as listed                           |
| Failure spike       | failures in the last hour at least max(5, 3x the 7-day hourly average)                                                | as listed                           |
| Spend spike         | model spend last hour over $2 or 4x the 7-day hourly average; one person over $3 in a day                             | see question 2                      |

The worker's own `queueAlerts.ts` stays as is (fast, in-process); the cron is the outside
check that catches what the worker cannot.

## 7. Build plan

Each stage ships on its own and is useful alone.

| #   | Stage                                                                                                       | Size     | Ships                        |
| --- | ----------------------------------------------------------------------------------------------------------- | -------- | ---------------------------- |
| 0   | Split the row loaders out of `loadLiveWork` so they take a scope; no behavior change                        | 1 day    | nothing visible              |
| 1   | `/admin/live` Right now + Workers, content-free; sidebar link                                               | 2 days   | the main screen, live        |
| 2   | Last hour / Today / Spend / Failures: index + RPC migrations, counts panel                                  | 1.5 days | numbers and spend            |
| 3   | Zoom: person and project pages, Coming up                                                                   | 1.5 days | drill-in                     |
| 4   | Inspect: logged content API, read-only reuse of run view, outside-agent session view, links into admin chat | 2 days   | looking inside, with a trail |
| 5   | `founder-watch` cron + red strip + `PRIVATE_LIBRI_WORKER_URL`                                               | 1.5 days | emails when things break     |

Total about 9.5 days. Stage 1 alone answers "what is happening right now".

Reused from the per-user live view: `assembleLiveWork` (all visibility rules), the row
loaders, the `BACKGROUND_WORK` catalog names, `LiveWorkRows.svelte` and `live-work.css`, the
`createLiveWork` polling store, `AgentSessionView.svelte`. Reused from admin: `is_admin`
gate, `listFailedJobs` and its "Run again" allow-list, test-account filter, security event
logging, operations alert email.

Tests, all free:

| Test                                                                                                                                            | Catches                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Existing `live-work.service.test.ts` and `agent-session.service.test.ts` stay green after stage 0                                               | the per-user live view breaking         |
| Loader unit test: default payload has no label, prompt, title, said, or error message; `assertFounderLiveContentFree` throws on a planted field | content leaking onto the default screen |
| Route tests: non-admin gets 403 from `/api/admin/live` and `/inspect`; signed-out gets 401                                                      | anyone but DJ seeing it                 |
| Inspect test: log written before content returns; a failed log write returns an error and no content; DJ's own item writes no log               | unlogged reads                          |
| `founder-watch` unit tests: each rule's threshold, quiet when healthy, same id within an hour                                                   | missed or spammy emails                 |
| Migration rehearsal + `--role-probe` on both files                                                                                              | the RPC callable from a browser         |
| Narrow vitest runs only (`pnpm --filter @buildos/web exec vitest run <files>`)                                                                  |                                         |

Browser check: agents never sign in as DJ, and the test account is not an admin, so the final
look on prod is DJ's. Optional paid check (needs DJ's OK each run, about 1 cent on the current
chat model): send one chat as BuildOS Test and watch it appear and finish on `/admin/live`.

## 8. Open questions for DJ

1. **Project names on the default screen?** They are user-written but needed to make the page
   readable. Recommendation: show names; everything inside a project stays behind Inspect.
2. **Spend alert numbers.** Recommendation: email when the last hour passes $2 or 4x normal,
   or one person passes $3 in a day; raise them as revenue grows.
3. **Ask for a reason on Inspect?** Recommendation: optional one-tap chips, saved in the log;
   a required box would slow down debugging during an outage.
4. **Your own activity and test accounts.** Recommendation: hide test accounts by default
   (one toggle, like `/admin/jobs`), and show your own work in grey so it does not look like
   real users.
