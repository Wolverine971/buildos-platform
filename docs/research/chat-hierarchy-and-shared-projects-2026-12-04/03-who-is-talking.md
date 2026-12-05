<!-- docs/research/chat-hierarchy-and-shared-projects-2026-12-04/03-who-is-talking.md -->
<!-- doc-status: point-in-time -->

> **Point-in-time document.** Written 2026-12-04; describes the state of the
> system at that moment. It is not a current reference. Verify against code
> before acting on anything here.

# 03. Who is talking: people, teammates and agents

Two read-only agents (humans side, agents side). Index: [README](README.md).

"People" means three different things, and they live at different levels:

- **Teammates**: BuildOS users with access to a shared project (owner, editor, viewer). Project level and below.
- **Agents**: AI working for one person. Never a member in their own right.
- **Contacts**: entries in Knowledge. Private to the user, no access to anything.

## Humans (verified)

- **Who "you" are to the chat:** name and timezone only (`resolveUserPromptProfile` in
  `packages/agentic-chat-runtime/src/context/context-loader.ts`; identity line in
  `buildIdentityMissionSection`, `build-lite-prompt.ts`).
- **Members line** (`formatMembersLine`, `build-lite-prompt.ts`): up to 8 names and roles, nothing
  marks which one is the user. A "give work to the member whose role fits" rule appears only for
  multi-person projects.
- **Not loaded up front:** assignees (only via task details,
  `packages/agentic-chat-runtime/src/tools/ontology-task-detail.ts`), who changed what (overview
  tools return person ids, `overview-helper.ts`, `overview-reads.ts`), comments, "since you last
  looked", the Team feed.
- **View-only members:** writes are refused (`assertProjectWriteAccess`,
  `packages/shared-agent-ops/src/gateway/op-execution-gateway.access.ts`; RLS in
  `supabase/migrations/20260320000000_project_sharing_membership.sql`), but edit tools still load
  and the prompt doesn't say "view only", so the chat offers edits that fail.
- **Privacy:** chats are per user (filters in `apps/web/src/routes/api/chat/sessions/[id]/+server.ts`;
  the agent could not find a DB-level chat policy in migrations). Workspace is private
  (`supabase/migrations/20261023230000_workspace_foundation.sql`). Knowledge entries stay private;
  teammates see only public or project facts (`supabase/migrations/20261118300000_knowledge_project_sharing.sql`).
- **Everything level:** shared projects look like the user's own (`buildGlobalProjectIndex` drops
  "shared with you" and role). The overdue list covers every project the user can open, no
  "assigned to you" filter. Pending invites not visible.
- **Works:** "assign to Jane" with notification (`assignee_handles` in
  `packages/agentic-chat-runtime/src/catalog/definitions/ontology-write.ts`), tagging
  (`tag_onto_entity`). Chat can't read or post comments.

## Agents (verified)

Every agent works for one person. The `agent` actor kind exists but only a built-in System actor
uses it (`supabase/migrations/20250601000001_ontology_system.sql`).

| Agent                                       | Works for            | Reach                                                                                                                                                              | Limits / approval                                                                                                                         | Chat sees it?               |
| ------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| In-app chat                                 | the user             | where opened                                                                                                                                                       | acts as the user; `delegate_task` only in a project                                                                                       | is the chat                 |
| Connector (Claude, ChatGPT, Codex)          | whoever connected it | all own projects or selected, plus Workspace; others' projects need owner setting + user approval (`apps/web/src/lib/server/agent-call/project-access.service.ts`) | in others' projects: add only, own items, no deletes, 50/day (`packages/shared-agent-ops/src/gateway/op-execution-gateway.guest-lane.ts`) | no                          |
| Background agent run                        | whoever started it   | one project or global                                                                                                                                              | changes held for the AI Inbox; max 3 running (`apps/web/src/lib/server/agent-runs/dispatch.ts`)                                           | partly                      |
| Project steward (beta)                      | owner                | one project                                                                                                                                                        | owner switches on (`apps/web/src/lib/server/project-steward.service.ts`)                                                                  | yes, recent changes labeled |
| BuildOS workers (link filer, brief, review) | the user             | various                                                                                                                                                            | filing with Undo; others suggest                                                                                                          | via brief                   |

Status lines (`report_agent_status`) require a project; nothing at Everything or item level.
Remote agent assignments (send work to Codex or Claude Code) are design only:
`docs/architecture/REMOTE_AGENT_ASSIGNMENTS_2026-12-02.md`.
