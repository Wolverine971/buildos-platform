<!-- docs/specs/SPECS-ARCHIVE-SUMMARY.md -->

# Archived specs: summary

**Status:** summary of archived docs, written 2026-11-30. Files live in [docs/archive/docs/specs/](../archive/docs/specs/).

## Never built (no code)

- `tree-agent/`, `homework/`, `djflow/`, `question-tree-admin-experiment-*`: agent tree,
  homework runs, DJFlow and the question-tree experiment have no code today.
- `WORKING_NOTES_RESEARCH_LOG_SPEC`, `ONTOLOGY_RELATIONSHIP_FSM_SPEC`, `AGENTIC_CHAT_TURN_SUPERVISOR_SPEC`
  (the supervisor was removed), `agentic-chat-core-elements*` (concept essays), `BRIEF_CHAT_SPEC` (draft).

## Built, then superseded

- Agentic chat design history: `agentic-chat-skill-tool-architecture-v2`, `agentic-chat-skills-system`,
  `agentic-chat-tool-surface-refactor-plan`, `AGENTIC_CHAT_TOOL_SURFACE_REEVALUATION`,
  `agentic-chat-cruft-removal`, `agentic-chat-lite-prompt-consolidation`, `agentic-chat-operating-model`,
  `AGENTIC_CHAT_DETACHED_TURN_EXECUTION_PLAN`, `AGENTIC_BUILDOS_SEARCH_SPEC`, `AGENTIC_CHAT_MULTIMODAL_SUPPORT_SPEC`,
  `agent-context-saturation`, `agent-token-tracking`. All replaced by
  [AGENTIC_CHAT_ARCHITECTURE.md](../architecture/AGENTIC_CHAT_ARCHITECTURE.md). Skills still exist
  (`apps/web/src/lib/services/agentic-chat/tools/skills/`), and search lives in
  `packages/agentic-chat-runtime/src/tools/ontology-search.ts`.
- Domains (`buildos-domain-*`, May snapshot). MCP: `buildos-mcp-hardening-plan`, `-audit-fixes`, `-lethal-trifecta-self-audit`,
  `-permission-requests-plan`, `connect-your-agents-promotion-readiness`. The server is
  `packages/buildos-mcp-server/`; permission requests are in
  `apps/web/src/lib/server/agent-call/permission-requests.service.ts`.
- Ontology: `ONTOLOGY_AUTO_ORGANIZATION_SPEC`, `PROJECT_ONTOLOGY_LINKING_PHILOSOPHY`,
  `AGENTIC_CHAT_PROJECT_CONTEXT_ENRICHMENT_SPEC`. The live graph spec is
  [PROJECT_GRAPH_QUERY_PATTERN_SPEC.md](./PROJECT_GRAPH_QUERY_PATTERN_SPEC.md).
- Shipped plans: `PROJECTS_DESKTOP_PLAN`, `CHAT_LINKS_RESUME_SHARE_PLAN` (the `/l` and `/s` routes),
  `PUBLIC_PAGES_SPEC` (data model changed since), `DOCUMENT_INTERACT_V0`,
  `AGENTIC_CHAT_TIMELINE_TABS_BRAINDUMP_ARCHITECTURE` (brain dump removed 2026-04-17),
  `WEB_APP_PERFORMANCE_AUDIT_2026-04-17`.

## Elsewhere

- `docs/product`: July–Aug activation, moat, thinking-loop and re-entry research; the review
  manager brief, superseded by [PROJECT_CLEANUP_CHANGE_SET.md](../product/PROJECT_CLEANUP_CHANGE_SET.md).
- `docs/example-projects`: the Dec 2024 seed-migration `*_REVIEW.md` files. Research and the guide stay live.
- `docs/features/sms-event-scheduling/research` (2025 research); `docs/integrations`: Libri
  handoffs, Stripe testing plan, Oct 4 Google OAuth packet.
- `docs/testing`: April tool-surface prompt tests, June AI Inbox smoke tests, test audits of 10-26 and 11-17.
