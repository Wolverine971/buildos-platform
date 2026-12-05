<!-- tasker/175-chat-fixes-from-hierarchy-review.md -->

# 175: Chat fixes from the hierarchy review

**Status:** DONE 2026-12-05. All 6 fixes built, deployed (`aedf24e09`), the copied Thinking logs moved to DJ's Workspace, and the paid live check passed ($0.0113). Small follow-ups under Left. · **Opened:** 2026-12-04 · **Sibling:** 176 (the underlying hierarchy)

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

## Done after the build (2026-12-05)

- **Deployed.** DJ shipped commit `aedf24e09`; the free preflight confirmed web and worker are on it.
- **The four shared Thinking logs moved to DJ's private Workspace** (DJ: "move the thinking logs"). They came out of BuildOS, The Cadre, The Cadre Content Operations and UXM Training Website, 14 entries in all (the 12 chat captures the review counted, plus two longer notes added to the BuildOS log on October 28). Each is now a plain note titled "Thinking log (from <project>)", readable only by DJ. No shared project has a Thinking log any more, and the saved versions followed the documents. The old change-log rows in those projects hold titles only, no words.
    - How it was done: the app's own Move, one batch per log, so each shows in Organize history with Undo. Move refuses Thinking logs by design, so each was first turned into a plain note. To put one back: Undo its batch, then set its title to "Thinking log" and its type to `document.context.thinking_log`.
    - Batches: UXM `863c9777`, Content Operations `ae922507`, BuildOS `01f38c1b`, The Cadre `2c35f0be`.

- **Paid live check run and passed** (DJ: "then do the live paid check"). Three real chat messages on production as the two test accounts, model `deepseek/deepseek-v4.1-flash`, cost **$0.0113**. Script: `apps/web/scripts/chat-context-live.mjs` (has a free `--fixture-only` mode).
    - Brief chat: named the item under "Attention Required" with no lookups, in 3.6 seconds.
    - Calendar chat, opened on one event: gave that event's place and notes, listed the week, and flagged an overlap.
    - Shared project chat as the teammate: said the teammate is a Collaborator who can add and change things and that BuildOS Test owns the project, and added the task asked for.
    - Change log: the new task is stored under the teammate, as made through BuildOS chat. The owner's task history shows the teammate's name.
    - Capture job, 10 minutes later: read the teammate's chat and copied nothing. No Thinking log was created, no document changed, and the project's next step ("Order Quartzline targets to advance range day prep.") came from the saved task, not from what the teammate said.
    - One check in the script failed on wording only: it looked for the word "editor" and the chat said "Collaborator", the name the Team section shows. The script now accepts both.
    - Not covered: an owner's chat in a shared project (START HERE from the owner only), a view-only member, and the 13-case battery.

## Left

1. **"My tasks" still needs a lookup.** Assignees are not loaded up front at any level, so the chat is told to check before calling a task yours. Loading them belongs with 176.
2. **About 16 kinds of change still write no log row** (document moves in the app, applying a suggested edit, changing a project's parent, and others listed in the review). They show on no screen and notify nobody. Not started; do them when one is missed.
3. **The steward's own opening line** still says words go to the Thinking log (`apps/web/src/lib/services/agentic-chat-lite/prompt/steward-sections.ts`). The steward is the dormant beta; left alone.

Checked and closed: the iPhone app has no calendar chat, so nothing to fix there.

## Exit

Met 2026-12-05: the copied words are moved, both services are deployed, and the paid live check passed. What is listed under Left is follow-up, not part of this exit.
