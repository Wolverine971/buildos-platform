<!-- README.md -->

# BuildOS Platform

**BuildOS turns messy thinking into structured work.** People talk or type the way they think, by
voice or text, and BuildOS organizes it into projects, tasks, goals, documents and context. They
then keep working on those projects with an agent in chat. Daily briefs, calendar planning and
Project Review keep the work current.

You'll see it described several ways: a thinking environment for people making complex things, a
project workspace you can talk to, a place to work alongside agents. All of them mean the same
product.

This monorepo holds the web app, the background workers, the iPhone app and the shared packages.
How a chat turn works end to end: [docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md](./docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md).

## Structure

```
buildos-platform/
├── apps/
│   ├── web/                  # SvelteKit 2 + Svelte 5 web app (Vercel)
│   ├── worker/               # Background workers: general, chat, Libri (Railway)
│   └── mobile/               # Expo iPhone app (thin client over the web API)
├── packages/
│   ├── shared-types/         # Generated DB types, queue types, API types
│   ├── shared-agent-ops/     # Agent operations, ontology and op gateway shared by web + worker
│   ├── shared-utils/         # Logging, metrics, shared utilities
│   ├── smart-llm/            # LLM abstraction (OpenRouter + fallbacks)
│   ├── supabase-client/      # Shared Supabase client configuration
│   ├── twilio-service/       # SMS / Twilio integration
│   ├── agentic-chat-runtime/ # Host-neutral chat contracts, tool catalog, loop semantics
│   ├── agentic-chat-client/  # Client-side chat core shared by the web app and the iPhone app
│   ├── api-client/           # Typed BuildOS API client used by the mobile app
│   └── buildos-mcp-server/   # Local stdio MCP bridge to the remote BuildOS connector
├── docs/                     # Cross-cutting docs (architecture, marketing, ops)
├── scripts/                  # Type generation, schema extraction, tooling
└── supabase/                 # Migrations and local Supabase config
```

## Tech Stack

- **Monorepo**: Turborepo 2.10 + pnpm 11 workspaces
- **Web**: SvelteKit 2 + Svelte 5 (runes) on Vercel (`nodejs22.x`)
- **Worker**: Node.js 22 + Express on Railway (three Railpack services)
- **TypeScript**: TypeScript 5.9 for SvelteKit and package build tooling; native TypeScript 7 for
  worker compilation and selected package typechecks
- **Queue**: Redis-free — Supabase-backed queue with PostgreSQL RPCs
- **Database**: Supabase (PostgreSQL + Row Level Security)
- **LLMs**: OpenRouter with provider fallbacks (`packages/smart-llm`); chat models are chosen in code
- **Auth**: Supabase Auth + Google OAuth
- **Billing**: Stripe (optional, behind `PRIVATE_ENABLE_STRIPE`)
- **SMS**: Twilio

## Getting Started

### Prerequisites

- Node.js **22.23.4+ within 22.x** or **24.22.1+ within 24.x** (`.nvmrc` and CI use 22.23.4)
- pnpm **>= 11** (the root package pins `pnpm@11.7.0`)
- A Supabase project
- OpenRouter API key (or OpenAI/Anthropic as fallback)

The web package accepts both Node lines. Vercel selects the newest supported build
major in that range (24.x); the SvelteKit adapter keeps server functions on `nodejs22.x`.

### Install & run

```bash
pnpm install

# Start package watchers, the worker, then the web app
pnpm dev

# Single app
pnpm --filter @buildos/web dev       # http://localhost:5173
pnpm --filter @buildos/worker dev    # http://localhost:3001
pnpm dev:mobile                     # Expo
```

### Environment

Copy `.env.example` to `.env` and fill in the required values. The full list lives in `.env.example`; the essentials are:

```bash
# Supabase
PUBLIC_SUPABASE_URL=
PUBLIC_SUPABASE_ANON_KEY=
PUBLIC_SUPABASE_PROJECT_ID=
PRIVATE_SUPABASE_SERVICE_KEY=

# LLMs (OpenRouter is primary; OpenAI is fallback)
PRIVATE_OPENROUTER_API_KEY=
PRIVATE_OPENAI_API_KEY=

# Google OAuth (Calendar)
PUBLIC_GOOGLE_CLIENT_ID=
PRIVATE_GOOGLE_CLIENT_SECRET=

# Web ↔ Worker
PUBLIC_RAILWAY_WORKER_URL=http://localhost:3001
PRIVATE_RAILWAY_WORKER_TOKEN=

# Stripe (optional)
PRIVATE_ENABLE_STRIPE=false

# PostHog analytics (optional — no-ops without a key)
PUBLIC_POSTHOG_KEY=
PUBLIC_POSTHOG_HOST=https://us.i.posthog.com
```

Naming convention: `PUBLIC_*` for client-accessible, `PRIVATE_*` for server-only.

## Common Commands

```bash
# Quality
pnpm typecheck                    # All configured packages
pnpm lint                         # All configured packages
pnpm lint:fix
pnpm format                       # Prettier
pnpm pre-push                     # typecheck + test + lint + build

# Tests
pnpm test:run                     # Full suite, no watch mode
pnpm test:run --filter=@buildos/web
pnpm test:run --filter=@buildos/worker
cd apps/web && pnpm test path/to/file.test.ts    # Single file
cd apps/web && pnpm test:llm      # Real model calls: costs money, ask DJ before running
cd apps/worker && pnpm test:scheduler

# Build
pnpm build
pnpm build --filter=@buildos/web
pnpm build --filter=@buildos/worker

# Generation
pnpm gen:types                    # Refresh public and libri via the Supabase CLI
pnpm gen:schema                   # Derive the public schema and its reference from local types
pnpm gen:all                      # Generate DB, web and mobile assets, format changed files, typecheck
pnpm gen:all --allow-stale        # Allow existing DB types when a refresh is unavailable
pnpm gen:all:full                 # Same generation with repo-wide path labeling and formatting
```

Fresh database types require `PUBLIC_SUPABASE_PROJECT_ID` and `SUPABASE_ACCESS_TOKEN` in
the environment or the root `.env` / `.env.local`. Turbo builds shared packages during typecheck.

Always use `pnpm`. Never `npm` or `yarn`.

## Deployment

- **Web** → Vercel. Config in `vercel.json`, including its cron jobs (billing/trial lifecycle, welcome/reactivation sequences, email campaigns and replies, email project updates, Gmail maintenance, webhook renewal, account deletions, retention cleanup — `vercel.json` is the current list).
- **Worker** → Railway. Three services deploy from repository root `/` with
  Railpack on patched Node 22: `railway.toml` (general worker: queue, scheduler, daily briefs),
  `railway.chat.toml` (agentic chat turns), `railway.libri.toml` (Libri). Healthcheck at `/health`.

See `docs/architecture/diagrams/WEB-WORKER-ARCHITECTURE.md` for the full topology.

## Conventions (Quick Reference)

- **Svelte 5 runes only** — `$state`, `$derived`, `$effect`. Never old reactive syntax.
- **API responses** — JSON endpoints must use `ApiResponse` from `$lib/utils/api-response`. Protocol endpoints (SSE, file downloads, webhooks, tracking pixels) may return raw responses.
- **Supabase access** — API routes use `locals.supabase` (user-scoped, RLS). Admin operations use `createAdminSupabaseClient()` from `$lib/supabase/admin`.
- **Design system** — [Inkprint](./apps/web/docs/technical/components/INKPRINT_DESIGN_SYSTEM.md). All components support light + dark modes with `dark:` prefix.
- **Formatting** — Tabs, single quotes, no trailing commas, 100-char print width. Configured in root Prettier.

Full guidelines in [`CLAUDE.md`](./CLAUDE.md).

## Documentation

- [Web app](./apps/web/README.md) — SvelteKit app
- [Worker service](./apps/worker/README.md) — background jobs & scheduler
- [Docs hub](./docs/README.md) — cross-cutting docs
- [Web docs hub](./apps/web/docs/README.md) — web features, technical notes, prompts, operations
- [Worker docs hub](./apps/worker/docs/README.md) — worker jobs, flows, queue, deployment
- [Agentic chat architecture](./docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md)
- [Web/worker topology](./docs/architecture/diagrams/WEB-WORKER-ARCHITECTURE.md)
- [Queue system](./docs/architecture/diagrams/QUEUE-SYSTEM-FLOW.md)
- [Inkprint design system](./apps/web/docs/technical/components/INKPRINT_DESIGN_SYSTEM.md)
- [Testing docs](./docs/testing/README.md)
- [Open loose ends](./tasker/README.md) — active tracker for verification/shipping work
- [Marketing docs](./docs/marketing/START_HERE.md)
- [CLAUDE.md](./CLAUDE.md) ⭐ — full working guide for contributors and AI agents

## Security

- Service role key is server-side only; never shipped to the browser.
- RLS enforced on all user-scoped tables.
- Stripe webhook signatures verified.
- Consumption billing guard blocks mutations for frozen accounts (402 response) in `hooks.server.ts`.

Report issues to the maintainers privately — see `docs/SECURITY.md`.
