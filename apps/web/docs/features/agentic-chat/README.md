<!-- apps/web/docs/features/agentic-chat/README.md -->

# Agentic Chat

The chat modal is BuildOS's capture and execution surface (it replaced the brain dump modal,
deprecated 2026-04-17). Turns are admitted by the web app and **executed on the dedicated chat
worker**; the old web SSE stream route and stream orchestrator are gone.

## Where things live

| Layer                     | Location                                                                      |
| ------------------------- | ----------------------------------------------------------------------------- |
| Modal UI                  | `apps/web/src/lib/components/agent/AgentChatModal.svelte` + `agent-chat-*.ts` |
| Client transport          | `apps/web/src/lib/components/agent/agent-chat-stream-controller.svelte.ts`    |
| Shared client core        | `packages/agentic-chat-client` (used by web and mobile)                       |
| Prewarm                   | `POST /api/agent/v2/prewarm`                                                  |
| Turn admission            | `POST /api/agent/v2/turns`, `/turns/[id]/cancel`, `/turns/[id]/reconcile`     |
| Admission services        | `apps/web/src/lib/services/agentic-chat-v2/` (see its `README.md`)            |
| Web-only tool adapters    | `apps/web/src/lib/services/agentic-chat/` (see its `README.md`)               |
| Tool catalog + loop rules | `packages/agentic-chat-runtime` (`/catalog`, `/loop` subpaths)                |
| Turn execution            | `apps/worker/src/workers/agentic-chat/` (see its `README.md`)                 |
| Session APIs              | `/api/chat/sessions/[id]` (resume, close, classify)                           |

## Read next

- Strategy and vocabulary (capabilities, skills, tools):
  [`docs/archive/docs/specs/agentic-chat-operating-model.md`](../../../../../docs/archive/docs/specs/agentic-chat-operating-model.md)
- Worker composition, folder map, and dependency rules:
  [`apps/worker/src/workers/agentic-chat/README.md`](../../../../worker/src/workers/agentic-chat/README.md)
- Live validation (paid; needs approval):
  [`docs/testing/agentic-chat-gate.md`](../../../../../docs/testing/agentic-chat-gate.md)
- Security: [pen-test assessment](./PENTEST_2026-06-22_ADVERSARIAL_ASSESSMENT.md) and the
  [pen-test kit](./pentesting/README.md)

The previous long-form web-runtime README (2026-08) and its tool-to-API mapping are archived at
`docs/archive/apps/web/docs/features/agentic-chat/`; much of their code map no longer exists.
