<!-- tasker/175-chat-fixes-from-hierarchy-review.md -->

# 175: Chat fixes from the hierarchy review

**Status:** All 6 BUILT 2026-12-04, not committed or deployed. The one database change is live in production (DJ's OK, 12-04). · **Opened:** 2026-12-04 · **Sibling:** 176 (the underlying hierarchy)

**DJ (2026-12-04):** "Let's start working on the problems that you identified and fixing those."

Where this came from:

- Review: [chat-hierarchy-adversarial-review_2026-12-04.md](../docs/technical/reviews/chat-hierarchy-adversarial-review_2026-12-04.md)
- One-page verdict: https://claude.ai/artifact/DpsTvwwzpbSrEPA63dSNvn
- Research: [docs/research/chat-hierarchy-and-shared-projects-2026-12-04/](../docs/research/chat-hierarchy-and-shared-projects-2026-12-04/README.md)

## What users get

1. **Your chat words stop leaking into shared projects.** In a project with teammates, nothing from anyone's chat is copied into the Thinking log. START HERE learns only from the owner's chats. A teammate's chat writes nothing to either document. Solo projects work as before.
2. **The chat knows who you are in a shared project.** It is told your role ("DJ is an editor, Jane owns it"), which member is you, that saves are visible to everyone, and that "my tasks" means tasks assigned to you. A view-only member is told plainly that nothing can be changed, and the chat stops offering edits.
3. **Everything chat knows which projects are someone else's.** They are listed with your role.
4. **A calendar chat sees your calendar.** It opens with the same project list as Everything chat, your BuildOS events for the next two weeks, and the event you clicked (as a record, with place and notes).
5. **A project chat knows your other projects exist.** It lists them by name and can read into one when you ask.
6. **Brief chat is safer and smarter about long briefs.** It keeps "Attention Required" when a long brief is trimmed, says when a brief is still being written, stops repeating the priority list, and treats brief text as data.
7. **Every change says who it came through.** "Jane", "Jane via BuildOS chat", "Jane's Claude", "Jane's background run", "BuildOS". One wording on every screen, instead of "Agent chat" on one, "an unnamed agent" on another and "Connected agent" on a third. A background run's changes and BuildOS's own cleanup are named for the first time. When the chat reads recent changes it gets names, not ids, so "what did Jane change?" has an answer.
8. **A shared project's "next step" is no longer written from a teammate's chat text.** It is written from what the chat saved, which members can already see.

## Calls made in the build (veto any)

DJ did not answer the review's four questions before asking for the build, so the recommended option was used for each.

- **Thinking log in shared projects: off for everyone**, owner included. The log has one reader in the product (a quote on empty project pages).
- **START HERE learns from the owner's chats only.** A teammate's decisions do not land there until a "share this with the project?" card exists.
- **No fixed team start date assumed**, so calendar and "other projects" were built alongside "who you are".
- **Zoom means reach, not move.** The chat reads into other projects from where it is. A breadcrumb that moves the chat is part of 176.
- **Shared means another person is a member.** Agent member rows do not count. The project's creator or a member with the owner role is the owner.
- **If the member lookup fails, capture waits** and tries again on the next sweep. It never writes when it cannot tell.
- **Calendar preload is BuildOS events only.** Google-only events still need the calendar tools; the chat is told so. Reading Google on every message would be slow and would put outside text into every calendar chat.
- **Prompt size caps re-baselined.** The check was already failing on main from earlier unrecorded growth; this work added 66 characters to the fixed part.
- **The label is stored when the change is written**, in a new field, and nothing old was rewritten. Changes from before 12-04 are read by the old hints through the same shared rule, so they word the same way but can still say "An agent" where no id was recorded.
- **Wording:** "BuildOS chat", "Background run", "BuildOS", "An agent" (unknown), the agent's own name for a connected agent. The run cards on the activity timeline still say "Agent run".
- **Who counts as the person:** Undo, a check-in answer and approving a "from your email" card are the person's own change. BuildOS's automatic saves from a chat (START HERE, Thinking log), auto-filing, cleanup and freshness fixes are BuildOS's. Approving something in the Inbox counts as the background run that proposed it.
- **Next step in shared projects** uses saved changes only, for everyone including the owner.

## What was built

| Piece                                                                                                                | Where                                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capture rule (solo / shared owner / shared teammate / unknown)                                                       | `apps/worker/src/workers/chat/checkpoint/supabaseCheckpointPorts.ts`, `checkpointCapture.ts`                                                                                                                                    |
| Role, other projects, shared projects, calendar events loaded                                                        | `packages/agentic-chat-runtime/src/context/context-loader.ts`, `context-models.ts`                                                                                                                                              |
| The lines the AI reads for those                                                                                     | `apps/web/src/lib/services/agentic-chat-lite/prompt/scope-sections.ts`, wired in `build-lite-prompt.ts`                                                                                                                         |
| "(the signed-in user)" on the Members line; calendar job line; documents rule no longer assumes you own the project  | `apps/web/src/lib/services/agentic-chat-lite/prompt/build-lite-prompt.ts`                                                                                                                                                       |
| View-only refusal that stands on its own in the app                                                                  | `packages/shared-agent-ops/src/gateway/op-execution-gateway.worker.ts`                                                                                                                                                          |
| Brief block: data label, trim by priority, no duplicate list, unfinished note                                        | `apps/web/src/lib/services/agentic-chat-lite/prompt/daily-brief-section.ts`                                                                                                                                                     |
| Free harness: safe cleanup, loads as the signed-in person, checks brief, calendar and other projects                 | `apps/web/src/lib/services/agentic-chat-v2/prompt-ladder.dump.test.ts`                                                                                                                                                          |
| Context cache version 9 to 10, so old calendar snapshots are not reused                                              | `apps/web/src/lib/services/agentic-chat-v2/context-cache.ts`                                                                                                                                                                    |
| Two new change-log fields: who it came through, and the run id (applied to production 12-04)                         | `supabase/migrations/20261204230000_project_log_change_channel.sql`                                                                                                                                                             |
| The one rule and wording for "who did this"                                                                          | `packages/shared-types/src/project-activity.types.ts`                                                                                                                                                                           |
| Writers store it: the change logger, the shared write point, background runs, Inbox approvals, BuildOS's own workers | `packages/shared-agent-ops/src/ops/async-activity-logger.ts`, `packages/shared-agent-ops/src/gateway/`, `apps/worker/src/workers/`                                                                                              |
| Six screens read it the same way                                                                                     | `apps/web/src/lib/server/what-changed.service.ts`, `activity-timeline.service.ts`, `log-agent-attribution.ts`, `project-team.service.ts`, `live-work.service.ts`, `packages/agentic-chat-runtime/src/context/steward-packet.ts` |
| Names on recent changes in the chat's project overview                                                               | `packages/agentic-chat-runtime/src/tools/overview-helper.ts`, `packages/agentic-chat-runtime/src/loop/tool-payload-compaction.ts`                                                                                               |
| Next step without chat text in shared projects                                                                       | `apps/worker/src/workers/chat/chatSessionActivityProcessor.ts`                                                                                                                                                                  |

## Checked

- Unit tests, all passing: runtime 1,051, shared ops and gateway 346, worker (capture, runs, cleanup, filing, next step) 354, web prompt and loader 215, web screens 153, shared types 10.
- Type checks: shared types, runtime, shared ops, worker and the full web check all pass (web: 0 errors across 9,283 files).
- **Database change:** rehearsed (against a 3-day-old schema copy, because this network could not take a fresh one), checked read-only against the live table, applied, and recorded in the migration ledger. Two empty fields were added; no existing row changed.
- **Live and free, on the test account:** three real change-log rows were written and read back with the right label field (person, BuildOS, and blank for an unknown), then removed.
- **Live and free, on the test account:** the harness ran twice. A project chat named the second sample project, a calendar chat carried the Calendar block, a brief chat carried the brief, and no sample rows were left behind.
- **Not run:** any paid or live AI chat. The capture rule has never run against real shared-project chats; its tests use fixtures.

## Left

1. **Deploy.** The capture rule, the next-step rule and the background workers run in the worker (Railway); the rest is web. Nothing is live until both ship. The database is ready for either order.
2. **Words already copied.** 12 captures of the owner's chat words sit in the Thinking logs of 4 shared projects, readable by teammates. DJ's call: leave them, or move those logs into the owner's Workspace (a production data change).
3. **One paid live check after deploy**, when DJ OKs it: a brief chat, a calendar chat, and a two-account shared-project chat as the teammate. The ask will name the model and the cost.
4. **"My tasks" still needs a lookup.** Assignees are not loaded up front at any level, so the chat is told to check before calling a task yours. Loading them belongs with 176.
5. **About 16 kinds of change still write no log row** (document moves in the app, applying a suggested edit, changing a project's parent, and others listed in the review). They show on no screen and notify nobody. Not started; do them when one is missed.
6. **The steward's own opening line** still says words go to the Thinking log (`apps/web/src/lib/services/agentic-chat-lite/prompt/steward-sections.ts`). The steward is the dormant beta; left alone.

Checked and closed: the iPhone app has no calendar chat, so nothing to fix there.

## Exit

DJ's call on the copied words made, both services deployed, and the one paid live check passed.
