<!-- docs/technical/reviews/REVIEWS-SUMMARY.md -->

# Archived technical reviews: summary

**Status:** summary of archived docs, written 2026-11-30. Agentic chat audits have their own
summary: [AGENTIC_CHAT_AUDITS-SUMMARY.md](../../architecture/AGENTIC_CHAT_AUDITS-SUMMARY.md).

## What was decided and what shipped

**Database and Supabase (2026-07 to 09)**

- Schema/RPC audit (07-30): findings led to the RLS lockdown and security migrations.
- Supabase fitness (09-24): keep production on Micro, fix reliability first. DJ kept the QA branch,
  then deleted it the same day. Containment migration applied; the chat worker polls every 5 s.
- Migration status (09-24): unrecorded migrations reconciled. The raw `supabase-health` snapshots
  were removed (git history keeps them); the report summaries are archived.

**Code quality and repo health**

- API/service audit (07-03), repo cleanup (08-26), test type debt (08-26, 1,443 diagnostics),
  repo health (09-28), Svelte skills audit (10-31): fixes landed; rules now live in
  [apps/web/AGENTS.md](../../../apps/web/AGENTS.md).
- Code triage (10-18): round 1 shipped in `9735aa719`; round 2 became trackers 125–136.

**Features and flows**

- Project loops (07-04): P0 chat-type fix and dedupe/memory fixes; code cites it by name.
- MCP permission requests (09-30): shipped behind a flag (`request_buildos_permission`).
- Cadre chat context (10-16), session route (10-18), chat links (10-19), modal performance (09-05):
  fixes shipped; the session-route `it.fails` reproductions documented unmet contracts.
- Specialist pilot and speed audit (09-20, 09-23), DJFlow prototype (09-12): pilots only. DJFlow
  has no code.
- April tool-schema reviews, book-writing eval (07-29/30) and the agent chat ontology integration
  spec: superseded by the current runtime.

## What's still true

- Database health: `scripts/supabase-health/`; migration rehearsal: `scripts/migration-rehearsal/`.
- Current chat architecture: [AGENTIC_CHAT_ARCHITECTURE.md](../../architecture/AGENTIC_CHAT_ARCHITECTURE.md).

## Where the detail lives

[docs/archive/docs/technical/reviews/](../../archive/docs/technical/reviews/) and [docs/archive/docs/technical/](../../archive/docs/technical/).
