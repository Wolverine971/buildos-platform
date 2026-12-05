<!-- docs/technical/reviews/chat-hierarchy-adversarial-review_2026-12-04.md -->
<!-- doc-status: point-in-time -->

> **Point-in-time document.** Written 2026-12-04; describes the state of the
> system at that moment. It is not a current reference. Verify against code
> before acting on anything here.

# Adversarial review: chat hierarchy and shared projects

Reviews [the research folder](../../research/chat-hierarchy-and-shared-projects-2026-12-04/README.md),
as asked by [the handoff](../../plans/chat-hierarchy-adversarial-review-handoff_2026-12-04.md).
One-page visual version: https://claude.ai/artifact/DpsTvwwzpbSrEPA63dSNvn

How this was checked: four read-only code checkers (one per research file), then I re-read the
lines behind every finding that changes the plan. Live database: rule listings and counts only,
never content. Free tests only. Nothing paid, no live chat, no writes.

## The verdict

1. The research is mostly right on facts (8 of 12 claims hold, 3 are partly right, 1 is wrong),
   but it is wrong on the two that made the plan look big: chats are already locked per person in
   the database, and one conversation can already change what it is about. Neither needs new
   foundations.
2. The model is built for usage that does not exist yet: 0 brief chats and 0 calendar chats in 90
   days (against 402 project chats), 6 shared projects, 0 view-only teammates, and a Thinking log
   that nothing in the product reads.
3. Build the small version: stop Thinking log capture in shared projects in both directions (your
   own chat words have already been copied 12 times into logs your teammates can read), tell the
   chat who you are, make calendar chat load the calendar, and let project chat see your other
   projects. Park the lens switcher, per-person logs, and "what you don't know yet".

## Numbers the research did not have (live count, 2026-12-04, numbers only)

| What                                                    | Count                                                                  |
| ------------------------------------------------------- | ---------------------------------------------------------------------- |
| Project chats, last 90 days                             | 402                                                                    |
| Everything chats, last 90 days                          | 46                                                                     |
| Brief chats, last 90 days                               | 0                                                                      |
| Calendar chats, last 90 days                            | 0                                                                      |
| People who chatted, last 30 days                        | 9                                                                      |
| Shared projects (any teammate)                          | 6, with 8 teammate seats, 0 view-only                                  |
| Projects with a Thinking log                            | 20 (4 of them shared with an editor)                                   |
| Teammate chat words captured into a shared log          | 0                                                                      |
| Owner chat words captured into a log teammates can read | 12 captures across 4 projects                                          |
| Teammate project chats ever                             | 12 by 5 people. Only 1 since auto-capture launched (2026-12-03, short) |

Caveat on the zeros: brief chat fed the AI nothing until today, and the chat buttons only moved
onto pages today. Zero use may mean "broken and hidden", not "nobody wants it".

## The 12 claims

Verified means read in code or in the live database's rule list. Inferred is marked.

| #   | Claim                                                                                                                                                         | Status                                     | What is true, and where                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Brief chat loaded the brief but never showed it to the AI                                                                                                     | CONFIRMED                                  | Before commit `3ca8c09aa` nothing in the prompt folder read the brief's summary or priorities. The fix is no longer "uncommitted": it is in commit `3ca8c09aa` (19:00 today), which is local and not pushed yet, so it is not live.                                                                                                                                                                                                                                                                                                                                                                           |
| 2   | Calendar chat loads only the Workspace id; Today passes the event only as draft text                                                                          | PARTLY                                     | Loading: confirmed (`packages/agentic-chat-runtime/src/context/context-loader.ts:3522`). It is worse than stated: calendar chat gets less than Everything chat (no project list, no recent chats, `context-loader.ts:3356`). The event id is sent (`apps/web/src/routes/today/+page.svelte:1341`), but (inferred) it never reaches the AI's text.                                                                                                                                                                                                                                                             |
| 3   | Project chat cannot see your other projects without a tool call                                                                                               | CONFIRMED                                  | No list of other projects is loaded, only the parent and sub-projects. Correction: tools that reach across projects are still there (an all-projects summary, lookup by name). The search and list project tools are removed (`packages/agentic-chat-runtime/src/catalog/surfaces.ts:210`).                                                                                                                                                                                                                                                                                                                   |
| 4   | Members line never marks you; view-only members get edit tools that fail                                                                                      | CONFIRMED                                  | `apps/web/src/lib/services/agentic-chat-lite/prompt/build-lite-prompt.ts:1038` prints name and role only. A chat needs read access only (`apps/web/src/lib/services/agentic-chat-v2/access-checks.ts:84`), tools are never narrowed by role, and the save is refused (`packages/shared-agent-ops/src/gateway/op-execution-gateway.access.ts:288`). New: the refusal tells the AI to show a "who can allow it" detail that in-app chat never receives. The prompt also assumes you are the owner (`build-lite-prompt.ts:2129`).                                                                                |
| 5   | At Everything, shared projects look like yours; overdue includes teammates' tasks                                                                             | CONFIRMED                                  | The database returns "shared" and your role; the code drops both (`context-loader.ts:1334`). Overdue lists have no "assigned to you" filter (`supabase/migrations/20260929150000_chat_reads_exclude_archived.sql:129`). The daily brief has the same gap (inferred from `apps/worker/src/workers/brief/ontologyBriefDataLoader.ts:2133`).                                                                                                                                                                                                                                                                     |
| 6   | The change log records nearly every change; chat, connector and background changes share one label; background runs have no run id; about 6 paths log nothing | PARTLY                                     | The label and run id parts hold. The log is weaker than claimed: about 16 paths log nothing, not 6 (document moves in the app, applying a suggested edit, changing a project's parent, Consolidate, more). "Before and after" is not a real diff: document edits never log the body. Logging is best effort, not awaited, with no database trigger. Rows are deleted on purge and account deletion. The source label comes from a browser header, so it is a hint, not proof.                                                                                                                                 |
| 7   | Per-item "who has seen this" is not stored anywhere durable                                                                                                   | CONFIRMED                                  | Only per-project last-opened, overwritten each visit. New: teammates can see each other's last-opened time even with "hide presence" on (`apps/web/src/lib/server/project-team.service.ts:816`).                                                                                                                                                                                                                                                                                                                                                                                                              |
| 8   | Thinking log capture is on for all, near-verbatim, unsigned, one shared doc, follows any editor's chat; removal cards go to the teammate                      | CONFIRMED                                  | Corrections: owners and editors only, never view-only. The entry has no name, but the document's history shows which teammate "edited" it that minute, so it is not anonymous. The chat title is copied in too. START HERE additions have the same problem and save with no review.                                                                                                                                                                                                                                                                                                                           |
| 9   | Documents cannot be hidden from one member, so a private log needs its own storage                                                                            | HALF WRONG                                 | First half confirmed. Second half wrong: each person's Workspace has exactly one member by database rule (`supabase/migrations/20261023230000_workspace_foundation.sql:15`), so a document there is already private. No new storage needed.                                                                                                                                                                                                                                                                                                                                                                   |
| 10  | 20 projects with a Thinking log, 4 shared with an editor, 0 teammate captures                                                                                 | CONFIRMED                                  | Re-counted, same numbers. What it missed: the owner's words going to teammates has happened 12 times, and step 1 does not address that direction.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 11  | Chats are private per user at the database level                                                                                                              | CONFIRMED, stronger than the research said | The live database has owner-only rules on chat sessions (read, add, change, delete), and messages and tool records are reachable only through your own session. The research could not find them because these rules were created outside the migration files. Every code path I sampled that reads chats also filters by owner. The real leaks are background jobs that copy chat words into shared documents (claim 8). Risk: nothing in the repo protects these rules from drift.                                                                                                                          |
| 12  | Resuming needs the same type and item, so one conversation across zoom is impossible without a session-model change                                           | WRONG                                      | A send with a mismatched scope is refused (`apps/web/src/lib/services/agentic-chat-v2/worker-turn-preparation.server.ts:1269`). But a chat's scope is a changeable field with three shipped ways to change it: creating a project or moving a task mid-chat (`supabase/migrations/20260828040905_agentic_chat_worker_session_handoff.sql:178`), the "Continue in project" button (`apps/web/src/routes/api/chat/sessions/[id]/move-to-project/+server.ts:63`), and focusing a task or doc inside a project. What blocks zoom is the chat window, which starts a new chat whenever you pick a different place. |

## Attacking the model

### Lens as a separate setting: does not hold

- A lens is today's "chat kind" with a new name. Calendar tools are already on every chat, so a
  lens changes only what is preloaded and the starter buttons.
- Where times lens is a grid of 12 or more combinations to load, test and keep working. Today
  there are 7 kinds, one was empty (calendar) and one was silently broken for 3 months (brief).
- You already rejected a generic "what's on screen" field in favor of scoped, preloaded chats. A
  lens picker is the same grid coming back as a control.
- Two of the four lenses had zero chats in 90 days.
- **Simpler:** the page you open chat from decides what is preloaded. Calendar page: the Everything
  chat plus your next two weeks of events. A project's calendar: the project chat, which already
  loads that project's events. Brief page: the brief (done). A person: already built. No lens
  control in the chat header.

### "Two records, everything else is a view": holds as a direction, breaks as a promise

- The change log has holes by design (claim 6). A view over it will miss changes, and teammate
  notifications ride on the same rows, so an unlogged change also notifies nobody (inferred).
- "What each person has seen" is not one record. It is five signals of different quality (project
  opens, comment reads, notifications, brief contents, live presence).
- The model already admits a third store (private chat logs), so it is not two.
- Privacy: every member, view-only included, can read every log row, with the chat session id and
  the stored before and after. That reveals that a teammate used chat and when, not what they
  asked. Fine today. A "gap view" must only ever be built from changes, never from chat activity.
- Scale is not the issue: the log is indexed by project and time, and the existing "since you last
  looked" reads at most 30 days and 1,500 rows.
- **Simpler:** keep one change log and say plainly that it is best effort. Fix it at the one shared
  place every chat, connector and background change passes through: stamp who it came through
  (you, your chat, your Claude, a background run, BuildOS) and the run id. Use one label function.
  Leave the 16 unlogged paths until someone misses one.

### Private plus public chat logs: do not build

- The Thinking log has one reader in the whole product: a quote on empty project pages. 93 captures
  exist, each costing two model calls.
- A private chat log duplicates chat history, which is already private per person.
- A public chat log ("what I decided and changed, signed") duplicates the change log plus START
  HERE's Decisions.
- Nobody reads the log that exists. A second, public one has no reader either.
- **Simpler:** a signed line in START HERE's Decisions ("DJ, Dec 4: ...") is the public record.
  Chat history is the private one. If you later want your raw words kept per project, that is a
  document in your own Workspace, which is already private (claim 9).

### "What you don't know yet": rename it and stop at the project level

- With project opens only, opening a project marks everything in it as seen, and a visit ends after
  30 quiet minutes. It over-counts what you know.
- It also counts your own agents' changes as news and misses every unlogged change.
- A per-item "last seen" table is a history of who looked at what and when. That is surveillance
  data on teammates, and "hide presence" does not even hide last-opened time today.
- "Seen" is not "knows". The name promises more than any data can deliver.
- **Simpler:** "New since you were last here", per project, from the existing count, with names.
  Give it to the chat as one line. Skip the per-item table.

### One conversation across zoom and lens: cheaper than feared, with one real trap

- The session model is not the blocker (claim 12).
- Cost is not the blocker. The tool list is about 88% of what each message sends (about 23,700 of
  26,900 tokens in the size test); the page-specific context is small. Each move between
  Everything (71 tools) and a project (83 tools) costs one full-price message, since the saved
  prefix no longer matches. No per-section caching is set up, only a per-chat cache key.
- The AI's memory across a move is thin: after 8 messages it keeps a 420-character summary and the
  last 4 messages. "Same conversation" is mostly what stays on your screen.
- **The trap:** auto-capture files a chat's words under whichever project the chat is in when it
  runs (`apps/worker/src/workers/chat/checkpoint/supabaseCheckpointPorts.ts:321`). A chat that
  starts in a private project and zooms to a shared one would have its earlier words saved into the
  shared project's documents (inferred from the code, not run). Zoom must not ship before capture
  is fixed.
- History and "recent chats in this project" file a chat under the last place it visited.
- **Simpler:** do not move the chat. Let it reach. Give project chat a one-line list of your other
  projects and put the project lookup tool back, so "what about my other project?" just works.
  Zooming in already exists (the Continue button, and focus on a task or doc). That is most of
  "moves up and down in one conversation" without the breadcrumb.

### Agents as labels, not actors: holds for now

- Every change is recorded as the person. Verified.
- Breaks first at attribution in shared projects: a background run's changes and BuildOS's own
  cleanup carry no id at all, so the screen says "an unnamed agent". A teammate sees "Jane changed
  14 tasks at 3am" with no way to tell it was Jane's agent.
- Second: the name a teammate typed for their connected agent is shown to other members.
- Third, later: assigning work to an agent. Task assignees point at a table that already has an
  "agent" kind (only the built-in System one uses it), so the door is open when remote agents come.
- **Simpler:** keep labels. Make them accurate by storing the channel and run id when the change is
  written (same fix as the change log above).

### The build order: right first step, wrong details, wrong order

- **Step 1 is the right first move and it is small** (about one file,
  `supabaseCheckpointPorts.ts`, where the project is loaded). As written it has four problems:
    - It leaves the leak that has actually happened: owner words in logs teammates read (12 times).
    - "Removal cards go to the owner" is redundant if only owner chats are captured, and if teammate
      chats were captured it would show the owner text derived from a teammate's private chat.
    - Words skipped by the stopgap are gone for good unless backfilled, because the "captured up to
      here" marker still moves forward.
    - START HERE in shared projects stops learning decisions and open questions from teammates'
      chats. The chat, the brief, the steward and project review all read START HERE.
- Also outside step 1: a second background job follows teammates' chats and rewrites the shared
  project's "next step" (`apps/worker/src/workers/chat/chatSessionActivityProcessor.ts:165`).
  Whether it reads message text was not confirmed.
- **Step 2 is three things, not one small thing.** Marking you with your role is prompt-only and
  small. A read-only tool set is medium and helps nobody today (0 view-only seats). "Assigned to
  you first" needs assignees loaded (they are not, at any level) and a database function change.
- **Step 3 is not medium.** With 16 unlogged paths, no trigger and unawaited writes, "one honest
  record" is a rebuild. Only the stamp-at-the-gateway part is small.
- **The order puts the thing you asked for first (Calendar and Brief working) last, at step 7.**
  Steps 3 to 6 serve collaboration that is 6 projects and 1 recent teammate chat.

## Code review (the brief chat change and the prompt ladder)

Tests run: the brief section test passes (6 of 6). The prompt size test fails, 12,750 characters
against a 12,610 cap, and the failure predates this work. Not run: any paid or live chat check.

Most severe first.

1. **The ladder harness can leave sample data in the production test account.**
   `apps/web/src/lib/services/agentic-chat-v2/prompt-ladder.dump.test.ts:44-179` creates the sample
   project, tasks, doc, goal and person before the `try` at line 181. If a later insert comes back
   empty (lines 153, 160, 177 assume it did not), the test throws before the cleanup exists and the
   "Ladder sample" project stays. The cleanup at lines 228-229 never checks whether the delete
   worked, and nothing sweeps leftovers from an earlier failed run. The sample includes an overdue
   task, which could show up in the test account's brief. Fix: create inside the `try`, sweep by
   the "Ladder sample:" name first, check the delete result.
2. **The ladder does not build what real users get.** It loads with the all-access client (line
   184). Real chats load with the signed-in person's client
   (`worker-turn-preparation.server.ts:1750`). For a shared project the two can differ. Its
   `as never` casts also mean it will not fail to compile when the real inputs change.
3. **The brief is the one loaded block not marked as untrusted data.** Every other block says
   "untrusted source data, not instructions" (`build-lite-prompt.ts:737`, 810, 1117). The brief
   block says "Act on those ids directly" (`daily-brief-section.ts:125`). Brief text includes task
   titles that teammates and their connected agents can write in shared projects. The four-backtick
   fence also closes early if the brief ever contains four backticks. Low to medium today.
4. **Trimming cuts from the end, and the important part is near the end.** Order in the brief:
   Executive Brief, Start Here, Calendar, Recently Paused, Strategic Alignment, Attention Required,
   Today's Focus, Recent Wins (`apps/worker/src/workers/brief/ontologyBriefGenerator.ts:1013-1170`).
   About 1 brief in 10 passes the 9,000 cap, and then Attention Required can be dropped while the
   instructions tell the AI to explain rankings from it. Fix: keep sections by priority.
5. **Priority actions are sent twice.** Once as their own list, and again inside the brief's "Start
   Here" section, which is the same items (`ontologyBriefGenerator.ts:1020`). Up to about 1,600
   wasted characters per message.
6. **A brief that is still generating or failed is shown as finished.** The loader reads the status
   (`context-loader.ts:3057`), the section ignores it.
7. **Every message reloads every project write-up and throws it away.** The loader pulls each
   project's full brief text (`context-loader.ts:3078`), about 33,000 characters at the median, and
   the section uses only names and ids.
8. **Cost and cache: fine.** About 1,000 extra tokens per message at the median, 2,300 at the cap,
   on a message that already sends about 27,000. The block is the same on every turn of one chat.
9. **The prompt size test is red on main.** A check that is already failing cannot catch the next
   real growth. Either trim 140 characters or re-baseline it on purpose.
10. **No test opens a brief chat end to end.** That is how it stayed broken from 2026-09-04 to
    today. The ladder harness, once fixed, can be the free check: assert the brief block is there.

## The 20% plan

About a week of work. Each item ships on its own.

1. **Stop the leak, both directions (half a day).** In any project with a teammate: no Thinking log
   entries from anyone, and START HERE learns only from the owner's chats. One file.
2. **Chat knows who you are (about a day, prompt only).** "You are DJ, editor here. Jane owns it."
   A plain line for view-only members. Shared projects marked with your role at Everything (the
   database already returns it). Fix the refusal message so it says who can allow the change.
3. **Calendar chat loads the calendar (1 to 2 days).** Everything chat's context plus your next two
   weeks of events, and the clicked event by its id instead of draft text.
4. **Project chat can see sideways (half a day).** One line per other project, and the project
   lookup tool back.
5. **Never silently broken again (half a day).** Fix the ladder harness (findings 1 and 2) and make
   it assert that brief and calendar chats carry their data. Fix findings 3 to 6 in the brief block.
6. **Honest labels on changes (1 to 2 days).** Stamp the channel and run id at the shared write
   point, one label function, names instead of ids when the chat reads recent changes.

**Drop or park:** the lens control; private and public chat logs; migrating old Thinking logs; the
per-item "last seen" table; "what you don't know yet" beyond "new since you were last here"; the
breadcrumb zoom that moves a chat between projects; the read-only tool set; logging the 16 quiet
paths; the agent log view; agents as teammates.

## Questions for DJ

1. **Thinking log in shared projects.**
   (a) Stop it for everyone in shared projects. Recommended: it closes the leak that has already
   happened and nothing reads the log.
   (b) Owner only, as proposed. Your words stay readable by teammates.
   (c) Keep it and sign each entry.
2. **Should START HERE learn from teammates' chats?**
   (a) Not for now, owner's chats only. Recommended as the stopgap.
   (b) Yes, but the teammate approves a "share this with the project?" card first.
   (c) Yes, automatically, as today.
3. **Is a real team starting in shared projects in the next two weeks?**
   (a) No fixed date. Recommended order then: items 1, 3, 4, 5 first, then 2 and 6.
   (b) Yes. Then items 1, 2 and 6 first, calendar after.
4. **Zoom.**
   (a) The chat reaches other projects from where it is. Recommended, half a day.
   (b) A breadcrumb that moves the same chat between projects. Bigger, and capture must be fixed
   first or words follow the chat into the next project's shared documents.
