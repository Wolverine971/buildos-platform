<!-- docs/research/chat-hierarchy-and-shared-projects-2026-12-04/02-chat-context-plumbing.md -->
<!-- doc-status: point-in-time -->

> **Point-in-time document.** Written 2026-12-04; describes the state of the
> system at that moment. It is not a current reference. Verify against code
> before acting on anything here.

# 02. How "what this chat is about" reaches the model

From one read-only plumbing agent plus the lead's own free prompt dumps. Index: [README](README.md).

## The path (verified)

1. **Open.** The app shell `apps/web/src/lib/components/layout/Navigation.svelte` owns the chat
   window. `handleOpenChat` picks project or Workspace from the reader or route
   (`apps/web/src/lib/components/layout/reader-chat-context.ts`). Pages ask for it with
   `openContextChat()` (`apps/web/src/lib/components/agent/open-context-chat.ts`, added
   2026-12-04, no payload). Other pages mount their own `AgentChatModal` (Today, Briefs via
   `BriefChatModal.svelte`, Knowledge).
2. **Chat window.** `agent-chat-shell-router.svelte.ts` turns launch props into context, project
   focus and knowledge focus.
3. **Request.** `agent-chat-stream-controller.svelte.ts` sends `context{type, entityId, projectId}`,
   `projectFocus`, `knowledgeFocus`, `knowledgeSelection`, `requestedSkillId`.
4. **Admission.** `apps/web/src/routes/api/agent/v2/turns/worker-admission-schema.ts` validates.
5. **Preparation.** `apps/web/src/lib/services/agentic-chat-v2/worker-turn-preparation.server.ts`
   finds or creates the session (focus in `chat_sessions.agent_metadata`), loads context
   (`packages/agentic-chat-runtime/src/context/context-loader.ts`), builds the system prompt
   (`apps/web/src/lib/services/agentic-chat-lite/prompt/build-lite-prompt.ts`).
6. **Tools.** `resolveGatewaySurfaceProfileForContextType`
   (`packages/agentic-chat-runtime/src/catalog/surfaces.ts`): project and ontology get the
   project set; project_create its own; everything else the global set. The worker narrows per
   turn.

## Context types, actually live

| Type                                                                  | Loads                                                                                                                             | Tools              |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| global                                                                | projects index + intelligence, Unsorted shelf, recent chats                                                                       | global (71)        |
| project / ontology                                                    | `load_fastchat_context` RPC: project, tasks ≤18, goals/milestones/plans ≤12, docs ≤20, events -7d..+14d ≤16, family, Workspace id | project (83)       |
| project + focus (task, doc, goal, plan, milestone, risk, requirement) | project + focus entity (a doc's full text)                                                                                        | project            |
| daily_brief                                                           | the brief (rendered only since the 2026-12-04 fix)                                                                                | global             |
| calendar                                                              | **only the Workspace id**                                                                                                         | global             |
| knowledge focus (rides a global chat)                                 | Everything + a person block after the user's message                                                                              | global, six pinned |
| daily_brief_update                                                    | nothing; nothing opens it                                                                                                         | global             |

Limits: `GLOBAL_CONTEXT_PROJECT_LIMIT` 8, `PROJECT_CONTEXT_TASK_LIMIT` 18, event window 7 past /
14 future days, Unsorted shelf 8 items, recent conversations 8 from 21 days
(`packages/agentic-chat-runtime/src/context/lay-of-the-land.ts`).

## Recipe for a new "about" context (the knowledge-focus pattern, commit 58df7e8f6)

Admission schema field, client command, launch prop in `AgentChatModal` and shell router, a
`x-focus.server.ts` loader (user's own access, fail admission if unresolved), preparation wiring
(prompt section + session metadata), worker placement after the user message, optional skill
preload, and a payload on `openContextChat()`. Also the prewarm route and mobile
(`apps/mobile/src/lib/chat/context.ts`).

## Testing gaps

The paid harness always sends `projectFocus: null` and no knowledge focus
(`apps/web/src/lib/tests/agentic-e2e/harness/worker-client.ts`), so focused chats can't be proven
there yet.

## The prompt ladder (free, reusable)

`apps/web/src/lib/services/agentic-chat-v2/prompt-ladder.dump.test.ts` builds the real system
prompt at each level for the "BuildOS Test" account (sample project and contact added, then
deleted). Run with `PROMPT_LADDER_OUT=<abs path>` set. Measured 2026-12-04, total chars:
Workspace 15,083; project 13,247; task 13,613; document 13,651; brief 15,931 (Daily Brief section
4,222, new); calendar 11,507 (nothing beyond rules); person 18,997 (person block 3,914). The shared
rules sections are ~10.6k chars at every level. The identity line says only "a proactive project
assistant operating inside BuildOS, working for the signed-in user" plus one sentence on the
project graph: it never explains Everything vs projects, Unsorted, the brief, the Inbox or agents.

## Unrelated failure seen (not caused by this work)

`apps/web/src/lib/services/agentic-chat-lite/prompt/prompt-size-budget.test.ts`: canonical project
system prompt 12,750 chars against a 12,610 cap, with and without the brief change.
