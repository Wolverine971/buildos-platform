<!-- apps/web/docs/technical/api/README.md -->

# Web API Documentation

The route handlers are the source of truth: `apps/web/src/routes/api/**/+server.ts`.

## Conventions

- Auth: Supabase session cookies; use the user-scoped Supabase client for normal requests and
  the admin client only for explicit privileged work.
- JSON endpoints return `ApiResponse` from `$lib/utils/api-response`. Protocol responses (SSE,
  downloads, pixels, webhooks) may return raw responses.
- Project data lives in the ontology tables (`onto_*`) behind `/api/onto/**`. The legacy
  `/api/projects/**` phase/task endpoints and `/api/braindumps/**` are gone; `/api/onto/braindumps`
  only reads capture history (`onto_braindumps`).
- Agentic chat turns are admitted by `POST /api/agent/v2/turns` and run on the worker; see
  [agentic chat](../../features/agentic-chat/README.md).

## Endpoint docs

- [Calendar](./endpoints/calendar.md)
- [Daily briefs](./endpoints/daily-briefs.md)
- [Notification preferences](./endpoints/notification-preferences.md)
- [Voice notes](./endpoints/voice-notes.md)
- [Ontology API](../../features/ontology/API_ENDPOINTS.md)

These are hand-written and can drift; check the handler before relying on a request or response
shape.

## Generated route reference

`pnpm --filter=web docs:api` writes a route reference, type list, and templates into this folder.
The 2025 output was deleted because it listed dozens of removed routes; regenerate it when you
need a full inventory and do not commit stale copies.

Retired endpoint docs (brain dumps, legacy projects/phases, utilities, admin sketch) are in
`docs/archive/apps/web/docs/technical/api/endpoints/`.
