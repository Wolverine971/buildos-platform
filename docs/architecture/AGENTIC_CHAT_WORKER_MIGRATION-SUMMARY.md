<!-- docs/architecture/AGENTIC_CHAT_WORKER_MIGRATION-SUMMARY.md -->

# Agentic Chat worker migration: summary

**Status:** summary of archived docs, written 2026-11-30. For how chat works today, read
[AGENTIC_CHAT_ARCHITECTURE.md](./AGENTIC_CHAT_ARCHITECTURE.md).

## What was decided

- Move chat-turn execution out of the web request into a bounded worker pool on Railway, keeping live updates, cancellation, persistence and recovery (master plan, 2026-07-29).
- Lock an executable admission/input contract first, then prove parity phase by phase (0–7) with paid hosted batteries before each exit gate.
- First-turn latency: one per-user Realtime topic (`chat-user:<user_id>`), with the session resolved inside the atomic admission transaction.
- Writes reach the worker only through reviewed mutation adapters. Larger or dependent batches go to a batch reviewer.
- Move the canonical tool catalog from `apps/web` into the shared runtime package without changing the tool surface (separation-of-concerns plan, 2026-08-25).

## What shipped

- Phases 0–3 (contract, runtime extraction, durable admission/stream/cancel/reconcile, worker bootstrap) by 2026-08-07. Phase 4 behavioral parity by 2026-08-18.
- Write path turned on for the canary worker on 2026-08-21. Public routing through the dedicated service on 2026-08-26, which retired the global web rollback.
- Gmail and Calendar stayed on the web path until the one-engine cutover on 2026-09-04. Since then, every turn runs on the worker.

## What's still true

- The contract lives in `packages/shared-types/src/agentic-chat-worker-contract.ts`. The catalog lives in `packages/agentic-chat-runtime/src/catalog/`.
- Only `apps/worker/src/chat-worker.ts` runs chat (`railway.chat.toml`). The general worker does not construct it.
- Persist first, then broadcast: `apps/worker/src/workers/agentic-chat/stream/stream-publisher.ts`. Dead turns are recovered by `apps/worker/src/workers/agentic-chat/host/stalled-recovery.ts`.

## Where the detail lives

The phase, slice, handoff and evidence docs (plus `evidence/` summaries) are in [the plans archive](../archive/docs/plans/).
Start with:

- [Master plan](../archive/docs/plans/AGENTIC_CHAT_WORKER_REALTIME_MIGRATION_PLAN_2026-07-29.md)
- [Write-path rollout result](../archive/docs/plans/AGENTIC_CHAT_WORKER_WRITE_PATH_ROLLOUT_RESULT_2026-08-21.md)
- [Full cutover plan](../archive/docs/plans/AGENTIC_CHAT_WORKER_FULL_CUTOVER_EXTERNAL_ACCOUNTS_PLAN_2026-08-24.md)
- [Separation of concerns](../archive/docs/plans/AGENTIC_CHAT_SEPARATION_OF_CONCERNS_PLAN_2026-08-25.md)
