<!-- docs/research/chat-hierarchy-and-shared-projects-2026-12-04/04-shared-project-records.md -->
<!-- doc-status: point-in-time -->

> **Point-in-time document.** Written 2026-12-04; describes the state of the
> system at that moment. It is not a current reference. Verify against code
> before acting on anything here.

# 04. Shared projects: change record, "what each person has seen", Thinking log

Three read-only agents plus one live count by the lead (numbers only). Index: [README](README.md).

The bet being tested: BuildOS needs only two records (what happened; what each person has seen),
and the agent log, names on changes, "what you don't know yet" and "my plate" are views over them.

## Record 1: what happened (verified)

`onto_project_logs` is the canonical per-change log (`apps/web/src/lib/server/what-changed.service.ts`
header). Rows carry person, project, item, action, before/after, chat session id, connected-agent
id and `change_source` (allowed values in
`supabase/migrations/20261203200000_project_log_link_filer_source.sql`). One logger:
`packages/shared-agent-ops/src/ops/async-activity-logger.ts` (best-effort: a failed log insert
doesn't block the change).

Coverage: app edits (labeled `api`, never `form`), Organize/fold/hand-off (`form`), in-app chat
(`agent_call` + chat session), connector (`agent_call` + agent id), background runs and Inbox
approvals (`agent_call` with **no run id, chat or agent id**), cleanup (`agent_call`), freshness
auto-apply (`agent_call` + triggering chat session, so it looks like chat), link filer
(`link_filer`).

Not logged (file-by-file search, may be incomplete): undoing a link filing
(`apps/web/src/routes/api/onto/link-filings/+server.ts`), goal reverse apply, documents created
under a task, capture checkpoint undo, the project emoji worker, assets and comments.

Labels disagree in six places (`what-changed.service.ts`, `activity-timeline.service.ts`,
`log-agent-attribution.ts`, `project-team.service.ts`,
`packages/agentic-chat-runtime/src/context/steward-packet.ts`, `live-work.service.ts`). Fix: store
one channel at write time (person, chat, connector, agent_run, buildos) and one shared label
function ("DJ", "DJ via chat", "DJ's Claude", "BuildOS").

Live work: `loadLiveWork` (`apps/web/src/lib/server/live-work.service.ts`) and `countInboxItems`
(`apps/web/src/lib/server/inbox.service.ts`) exist, but only in the web app; the in-app chat runs in
the worker and reads neither.

**Verdict:** agent log and "changed by others since you looked" are queries over existing records,
after three fixes (channel value, run id, missing log calls).

## Record 2: what each person has seen (verified)

- Per project: `onto_project_member_visits` (`last_opened_at`, `prior_opened_at`;
  `supabase/migrations/20261202210000_project_member_visits.sql`), computed in `summarizeSince`
  (`apps/web/src/lib/server/project-team.service.ts`).
- Per item: only a live presence mark, overwritten every ~25s
  (`supabase/migrations/20261203030000_project_presence.sql`,
  `apps/web/src/lib/components/live-work/project-presence.ts`), honoring `hide_presence`. No history.
- Comment threads: `onto_comment_read_states` per person per thread.
- Briefs: which items were in a brief (`ontology_brief_entities`); "read" only via email open
  pixel or a PostHog `brief_viewed` event.
- Notifications: per item only for assignments, tags, mentions; `read_at` is set in bulk.
- Chats: what a chat loaded (`chat_turn_events` context_selection) and changed
  (`chat_tool_executions`). Private: may count only in the user's own gap view.

Reliability ranking for "you know about it": you or your agent made it; assigned/tagged/mentioned;
commented or read comments; changed before your last project open (over-counts); in your brief.
Smallest addition for a per-item gap view: one per-item "last seen" table fed by the presence
check-in (throttled, respects `hide_presence`). Proposed, not built.

## Thinking log and START HERE (verified)

- Capture runs every minute over project chats active in 3 days, after 1,500 chars or 4 user
  messages since the last capture, or 10 minutes idle
  (`apps/worker/src/workers/chat/checkpoint/checkpointJob.ts`, `apps/worker/src/scheduler.ts`).
- It saves the user's own words nearly verbatim (90% word match or raw;
  `packages/shared-agent-ops/src/ontology/thinking-log.ts`), unsigned: entries say only
  `From chat "<title>"`. One `document.context.thinking_log` doc per project (oldest one wins,
  `apps/worker/src/workers/chat/checkpoint/supabaseCheckpointPorts.ts`).
- It follows any session whose owner can **edit** the project, so teammates' words land in the
  one shared doc. Capture is on for all users unless `CHAT_CHECKPOINT_CAPTURE_ENABLED=false`.
- START HERE is updated by the same run. A teammate's chat can add lines; removals become a review
  card filed under the teammate, not the owner (`apps/worker/src/workers/chat/checkpoint/checkpointCapture.ts`).
- Readers: the Thinking log only by the empty-project quote; START HERE by chat prompt, steward,
  daily brief and project review.
- Documents can't be hidden per member today (one member-read rule, no private field), so a
  private log needs its own per-person storage, like the Knowledge sharing pattern.

**Live count 2026-12-04 (numbers only):** 20 projects have a Thinking log; 4 are shared with an
editor besides the owner; 0 captures from non-owners so far. The leak is real but has not fired.
