<!-- docs/integrations/libri/LIBRI_WORKER-SUMMARY.md -->

# Libri worker: summary

**Status:** summary of archived docs, written 2026-11-30.

## What was decided

- Libri (the book research and OCR app) runs in its own Railway process, `libri-worker`. That process imports no general BuildOS scheduler, queue processor or chat runtime.
- The worker connects as a restricted `libri_worker` database role. It never holds the BuildOS service-role key. Storage access goes through brokered, single-use asset capabilities.
- Paid work is fenced: integer-microusd budget reservations, a provider cost ledger, one allowlisted OpenRouter call per OCR step, and operator-only exact-ID admission and dispatch.
- Each step is activated explicitly. Everything is off by default, starting with synthetic and OCR canaries, then exact-upload canaries.

## What shipped

- Phases 3A–5 (2026-08-29 to 09-01): isolated bootstrap and health, research run and step tables, access boundary, OCR provider and asset broker, atomic OCR execution, batch planner, admission, dispatch, and a read-only admission audit. Each phase was canaried in production.
- October 2026: exact-upload consumer and maintenance, sustained upload consumption, and chapter research stages.
- The safety audit (2026-09-01) gave a conditional pass: Convex stays read-only and is not retired.

## What's still true

- Entrypoint `apps/worker/src/libri-worker.ts`, deployed by `railway.libri.toml`. Domain code is in `apps/worker/src/workers/libri/`.
- `apps/worker/src/config/libriWorkerProfile.ts` defaults `LIBRI_WORKER_ENABLED` to false. `LIBRI_WORKER_ACTIVATION_MODE` must be one of: disabled, research, uploads, synthetic_canary, ocr_canary, upload_canary, upload_maintenance_canary. Production env vars decide what actually runs.

## Where the detail lives

All 23 Libri plans and phase receipts are in [the plans archive](../../archive/docs/plans/). Start
with:

- [Phase 3A bootstrap](../../archive/docs/plans/LIBRI_WORKER_PHASE_3A_BOOTSTRAP_2026-08-29.md)
- [Phase 3G atomic OCR execution](../../archive/docs/plans/LIBRI_WORKER_PHASE_3G_ATOMIC_OCR_EXECUTION_2026-08-31.md)
- [Post-migration safety audit](../../archive/docs/plans/LIBRI_POST_MIGRATION_BUILDOS_SAFETY_AUDIT_2026-09-01.md)
- [Exact-upload consumer](../../archive/docs/plans/LIBRI_UPLOAD_CONSUMER_2026-10-03.md)
