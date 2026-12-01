<!-- CLAUDE.md -->
<!--
CLAUDE.md (this comment is stripped when Claude loads it)
Auto-compact window: ~/.claude/settings.json -> env.CLAUDE_CODE_AUTO_COMPACT_WINDOW (600k).
Measure what this file and its neighbors cost per session: `pnpm context:audit`.
-->

@AGENTS.md

# BuildOS

BuildOS turns messy text or voice into structured work: projects, tasks, documents, daily
briefs, calendar plans, and agent-assisted work. Use `pnpm` for everything; `pnpm gen:all`
regenerates types.

## System map

- `apps/web` — SvelteKit 2 / Svelte 5 on Vercel (rules in `apps/web/AGENTS.md`).
- `apps/worker` — Express queue worker and scheduler; three Railway services
  (`railway*.toml`, `apps/worker/docs/deployment/RAILWAY_DEPLOYMENT.md`).
- `apps/mobile` — Expo iPhone app, a thin client over the web API.
- `packages/shared-types` — generated database and API types.
- `packages/smart-llm` — model routing through OpenRouter with provider fallbacks.
- `packages/shared-agent-ops`, `packages/agentic-chat-runtime` — shared agent ops and runtime
  contracts. Agentic chat overview: `docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md`.
- `packages/agentic-chat-client`, `packages/api-client` — chat client core and typed API client
  shared by web and mobile.
- `packages/buildos-mcp-server` — local bridge to the remote BuildOS MCP connector.
- `supabase/migrations` — PostgreSQL schema; Supabase Auth and RLS protect user data.

## Constraints

- Keep the dual TypeScript lanes: TS 5.9 for SvelteKit and `tsup`, `@typescript/native` where
  already configured. Turborepo must stay compatible with pnpm 11's patched-dependency lockfile.
- User-scoped Supabase client for normal requests; the admin client only for explicit privileged
  operations.
- JSON endpoints return `ApiResponse` (`$lib/utils/api-response`); SSE, downloads, pixels, and
  webhooks may return raw responses.

## Where to look

- Marketing and positioning: `docs/marketing/START_HERE.md` (lead with relief, not AI).
- Project Review terminology: `docs/product/PROJECT_REVIEW_TAXONOMY.md`.
