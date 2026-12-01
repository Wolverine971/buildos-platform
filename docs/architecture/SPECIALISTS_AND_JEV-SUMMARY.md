<!-- docs/architecture/SPECIALISTS_AND_JEV-SUMMARY.md -->

# Specialists and Jev (September 2026): summary

**Status:** summary of archived docs, written 2026-11-30. Verified against code at that date.

## What was decided

- Specialists are immutable, versioned definitions (expertise, instructions, contracts, allowed tools, model policy) that run as bounded stages inside explicit workflows such as project review and document organization. Specialists propose. Host code validates and renders.
- Jev is a stateless decision model. Each call ranks or picks one thing for one turn (which specialist, which context, which emails, which tool schemas) and keeps no state. Conversation stays with the chat model, and Jev never appears in user-facing copy.
- Project review went from v2 (richer evidence plus allowed abstention) to v3, an extractive contract where the model picks evidence and host code renders the facts. v3 came after v2 put a false overdue claim next to real citations.
- Rejected or replaced: the semantic turn-contract lane (`declare_turn_contract`), deleted 2026-10-18; and the TURN_ENGINE proposal (2026-11-05), which DJ declined in favor of hardening the `/lab/chat` thread design.

## What shipped (and what didn't survive)

- Survived: specialist definitions and published execution in `packages/agentic-chat-runtime/src/specialists/` (document organizer, project review v1–v3, recommendations, registry). Also Jev specialist recommendations (`apps/web/src/lib/services/agentic-chat-v2/specialist-recommendations.server.ts`), Jev email scan (`scan_email_inbox` in the worker), and Jev tool selection (`apps/worker/src/workers/agentic-chat/provider/jev-tool-selector.ts`).
- Absorbed into the chat loop: the read-fence and search reliability fixes, plus per-turn completion receipts (now partial-failure receipts in `apps/worker/src/workers/agentic-chat/turn/`).
- Removed: the `/workflow-lab` specialist workbench and the answer-comparison lab no longer have routes. The section-level context-ranker chips were never built. The context finder took over that job.

## What's still true (live docs)

- [AGENTIC_CHAT_ARCHITECTURE.md](./AGENTIC_CHAT_ARCHITECTURE.md): the current turn lifecycle
- [PUBLISHED_SPECIALIST_EXECUTION_2026-09-20.md](./PUBLISHED_SPECIALIST_EXECUTION_2026-09-20.md), [CONTEXT_FINDER_2026-09-22.md](./CONTEXT_FINDER_2026-09-22.md), [JEV_GLOBAL_CONTEXT_2026-09-23.md](./JEV_GLOBAL_CONTEXT_2026-09-23.md), [jev-freshness-radar-v1-plan.md](./jev-freshness-radar-v1-plan.md)
- Jev client: `packages/smart-llm/src/jev-client.ts`

## Where the detail lives

All in [docs/archive/docs/architecture/](../archive/docs/architecture/). The most useful:
[SPECIALIST_DEFINITIONS_V1](../archive/docs/architecture/SPECIALIST_DEFINITIONS_V1_2026-09-19.md),
[PROJECT_REVIEW_V3](../archive/docs/architecture/PROJECT_REVIEW_V3_2026-09-21.md),
[JEV_EMAIL_SCAN](../archive/docs/architecture/JEV_EMAIL_SCAN_2026-09-24.md),
[TURN_ENGINE_2026-11-05](../archive/docs/architecture/TURN_ENGINE_2026-11-05.md) and
[semantic turn contracts ADR](../archive/docs/architecture/decisions/2026-08-14-semantic-turn-contracts.md).
