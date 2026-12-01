<!-- apps/worker/docs/README.md -->

# Worker Service Documentation

Last verified against code on 2026-11-30.

`apps/worker` is the Railway service for everything that runs outside a web request. Web docs
live in `apps/web/docs/README.md`; monorepo docs in `docs/`.

## Three processes, three Railway services

| Entrypoint            | Railway config       | Runs                                                                                                     |
| --------------------- | -------------------- | -------------------------------------------------------------------------------------------------------- |
| `src/index.ts`        | `railway.toml`       | Express API (`src/app.ts`, `PORT` 3001), general queue (`src/worker.ts`), scheduler (`src/scheduler.ts`) |
| `src/chat-worker.ts`  | `railway.chat.toml`  | Agentic Chat turns only (`src/workers/agentic-chat/`, see its README)                                    |
| `src/libri-worker.ts` | `railway.libri.toml` | Libri jobs only                                                                                          |

The queue is `queue_jobs` in Supabase (RPCs `add_queue_job`, `claim_pending_jobs`,
`complete_queue_job`, `fail_queue_job`). There is no Redis or BullMQ.

## Current Stack

- Runtime: Node.js 22; native TypeScript 7 for worker build and type checking
- HTTP: Express 4 with bearer-token auth
- Scheduler: `node-cron`
- LLM access: `@buildos/smart-llm` (OpenRouter) and worker adapters
- Email: worker creates email records and calls the web app webhook; it does not send SMTP
- SMS: `@buildos/twilio-service`; push: `web-push` with VAPID keys; analytics: `posthog-node`

## Start Here

| Document                                                             | Use it for                                                     |
| -------------------------------------------------------------------- | -------------------------------------------------------------- |
| [QUICK_REFERENCE.md](QUICK_REFERENCE.md)                             | Commands, env vars, route summary, and operational checks      |
| [WORKER_JOBS_AND_FLOWS.md](WORKER_JOBS_AND_FLOWS.md)                 | Active job type matrix, producers, processors, and major flows |
| [WORKER_STRUCTURE_OVERVIEW.md](WORKER_STRUCTURE_OVERVIEW.md)         | Source layout and subsystem responsibilities                   |
| [deployment/RAILWAY_DEPLOYMENT.md](deployment/RAILWAY_DEPLOYMENT.md) | Railway setup and production verification                      |
| [features/daily-briefs/README.md](features/daily-briefs/README.md)   | Daily brief generation, backoff, calendar, and audio notes     |
| [features/EMAIL_TRACKING.md](features/EMAIL_TRACKING.md)             | Worker email tracking pixel behavior                           |

## Quick Development Commands

From the monorepo root:

```bash
pnpm --filter @buildos/worker dev
pnpm --filter @buildos/worker worker
pnpm --filter @buildos/worker scheduler
pnpm --filter @buildos/worker test:run
pnpm --filter @buildos/worker typecheck
pnpm --filter @buildos/worker lint
pnpm --filter @buildos/worker build
```

From `apps/worker/`, the same scripts are available without `--filter`.

## Required Environment

Validated at worker startup by `apps/worker/src/config/queueConfig.ts`:

```bash
PUBLIC_SUPABASE_URL=
PRIVATE_SUPABASE_SERVICE_KEY=
PRIVATE_OPENROUTER_API_KEY=
PRIVATE_RAILWAY_WORKER_TOKEN=
```

Important conditional variables:

- `PRIVATE_BUILDOS_WEBHOOK_SECRET` for notification email and calendar-sync
  callbacks to the web app
- `PUBLIC_APP_URL` for worker-generated links, defaulting to
  `https://build-os.com`
- `PRIVATE_TWILIO_ACCOUNT_SID`, `PRIVATE_TWILIO_AUTH_TOKEN`, and
  `PRIVATE_TWILIO_MESSAGING_SERVICE_SID` together for SMS
- `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` together for push notifications
- Google OAuth/calendar encryption variables when calendar sync or agent
  calendar operations are enabled

See `apps/worker/.env.example` for the expanded local template.

## Auth Model

`/health` and `/api/email-tracking/:trackingId` are public. Other worker API
routes require `Authorization: Bearer $PRIVATE_RAILWAY_WORKER_TOKEN`.

Worker-to-web callbacks use `PRIVATE_BUILDOS_WEBHOOK_SECRET`.

## General-Queue Job Types

Source of truth: the `queue.process(...)` calls in `src/worker.ts`. Do not document a job as
active unless it is registered there; some enum values remain only for old rows.

| Area           | Job types (processor folder under `src/workers/`)                                                                                                                                                                |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Daily briefs   | `generate_daily_brief` (`brief/`), `generate_brief_audio` (`briefAudio/`), `run_cycle` (`cycle/`)                                                                                                                |
| Notifications  | `send_notification`, `project_activity_batch_flush` (`notification/`), `schedule_daily_sms`, `send_sms`                                                                                                          |
| Chat follow-up | `classify_chat_session`, `capture_chat_checkpoint` (`chat/`)                                                                                                                                                     |
| Ontology       | `embed_onto_entity` (`embeddings/`), `build_project_context_snapshot` (`ontology/`), `extract_onto_asset_ocr` (`assets/`), `extract_task_entities` (`task-entities/`), `pick_project_emoji`, `workspace_suggest` |
| Agents + loops | `agent_run` (`agent-run/`), `buildos_project_loop` (`project-loop/`), `freshness_radar_scan`, `consolidation_run`                                                                                                |
| Knowledge      | `knowledge_enrich`, `knowledge_locate`, `knowledge_doc_mentions` (`knowledge/`)                                                                                                                                  |
| Other          | `transcribe_voice_note` (`voice-notes/`), `sync_calendar` (`calendar/`), `table_ai_fill` (`tables/`), `user_data_export` (`export/`)                                                                             |

`process_onto_braindump` and `onboarding_analysis` were removed with the brain dump flow.

## Scheduler

`src/scheduler.ts` owns every cron. Main jobs: hourly daily-brief scheduling; SMS reminders and
alert checks (when SMS sending is on); nightly public-page view refresh; hourly end-of-day
project loops plus a 03:00 UTC project audit and a 30-minute stalled-run reclaim; Operatives due
every 5 minutes; chat checkpoint and classification sweeps; document digest and inbox sort
sweeps; knowledge spend and new-signup alerts; agent-run cost reconciliation and stranded-run
sweeps; queue retention cleanup (`QUEUE_RETENTION_CLEANUP_CRON`). Several are behind env flags;
read the file before assuming one runs.

## Useful Production Checks

```sql
SELECT job_type, status, COUNT(*)
FROM queue_jobs
GROUP BY job_type, status
ORDER BY job_type, status;

SELECT id, queue_job_id, job_type, error_message, updated_at
FROM queue_jobs
WHERE status = 'failed'
ORDER BY updated_at DESC
LIMIT 20;
```

```bash
curl https://<worker-host>/health
curl -H "Authorization: Bearer $PRIVATE_RAILWAY_WORKER_TOKEN" \
  https://<worker-host>/queue/stats
```
