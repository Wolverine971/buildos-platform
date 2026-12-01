<!-- docs/architecture/AGENTIC_CHAT_AUDITS-SUMMARY.md -->

# Agentic Chat audits, Sept–Oct 2026: summary

**Status:** summary of archived docs, written 2026-11-30. For how chat works today, read
[AGENTIC_CHAT_ARCHITECTURE.md](./AGENTIC_CHAT_ARCHITECTURE.md).

## What was decided

- **One engine (2026-09-04).** The web SSE engine and its fallback were retired; the Railway chat
  worker executes every turn (one-engine handoff, SQL function audit for the drop migration).
- **Cheap acting model plus an independent batch reviewer.** The 09-02 turn-executor audit (15
  findings) and the 09-08 harness audit (119 verified findings, F1–F119) reshaped the prompt, tool
  surfaces, reviewer text, transport and executor resilience in work packages WP-A1 through WP-F.
- **Measure with the Cedar House battery.** Gate reruns (38/52 on 09-10, 45/52 on 09-14) drove the
  Task 82–90 chat-workflow repairs. DJ closed Task 90 with "record and stop" rather than reroute.
- **Durable workflow contract (Task 85).** The project-review lane got a frozen storage interface;
  see [agentic-chat-workflow-v1-contract.md](./agentic-chat-workflow-v1-contract.md).

## What shipped

- Worker audit fixes (09-23): fences, effect ledger and Realtime kept; seams and layout cleaned.
- Pipeline audit (10-17): ~87% of turn time is model passes, not plumbing. It led to shutdown
  requeue, batched persistence, admission rate limits and write deadlines.
- Task 113 (09-29): chat no longer reads archived records.
- Investigations once in `artifacts/` (post-deploy batteries, regressions, prompt rewrites, model
  and cost research) fed these fixes.

## What's still true

- `docs/technical/reviews/AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08.md` stays live on purpose: about
  108 code comments cite its finding IDs (F11, F18, F115…). Its lanes, receipts and evidence are
  archived.
- Live text preview is a flag (`AGENTIC_CHAT_LIVE_TEXT_PREVIEW` in
  `apps/worker/src/workers/agentic-chat/host/config.ts`). Check Railway before assuming it is on.
- Paid batteries still need DJ's approval each run: [agentic-chat-gate.md](../testing/agentic-chat-gate.md).

## Where the detail lives

- Reviews: [docs/archive/docs/technical/reviews/](../archive/docs/technical/reviews/) (`AGENTIC_CHAT_*`, `CHAT_WORKFLOW_*`, audit lane folders);
  investigations: [docs/archive/artifacts/](../archive/artifacts/); worker phases: [migration summary](./AGENTIC_CHAT_WORKER_MIGRATION-SUMMARY.md)
