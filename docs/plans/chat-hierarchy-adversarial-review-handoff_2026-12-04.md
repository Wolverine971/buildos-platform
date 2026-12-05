<!-- docs/plans/chat-hierarchy-adversarial-review-handoff_2026-12-04.md -->
<!-- doc-status: point-in-time -->
<!-- doc-health: ignore-paths — names the review file this handoff asks the reviewer to write -->

> **Point-in-time document.** Written 2026-12-04; describes the state of the
> system at that moment. It is not a current reference. Verify against code
> before acting on anything here.

# Handoff: adversarial review of the chat hierarchy and shared-projects model

You are reviewing a day of design research for BuildOS (repo root `buildos-platform`). The
founder, DJ, is **not sold** on where it landed. Your job is a detailed, adversarial review:
verify the factual claims against the code, attack the proposed model, and find the simplest
version that gets him what he wants. Assume the earlier agents were confident and sometimes wrong.

## Read first

1. `CLAUDE.md`, `AGENTS.md`, `apps/web/AGENTS.md`, `docs/testing/AGENT_GOTCHAS.md` (repo rules,
   test accounts, paid-test rules, "never classify language with regex").
2. [The research folder](../research/chat-hierarchy-and-shared-projects-2026-12-04/README.md):
   README (decisions, model, build order, code state), then findings 01 to 04.
3. The five pages it produced. Look at them when the findings point there: they hold the visual
   versions DJ reviewed (the hierarchy tree with per-node pseudocode, the real AI instructions at
   each level, the decided/open sorting). Live versions (read them with the claude-artifacts tools,
   `read_artifact`, if you have them):
    - Chat button moves onto each page (screenshots): https://claude.ai/artifact/1BkEsMuLZNDdaJco3eMWsb
    - Chat on every page, jobs marked works / partly / missing: https://claude.ai/artifact/NbyiCQKmoNuHvKvgywFa1t
    - What the AI knows, level by level (zoom × lens map, real prompts): https://claude.ai/artifact/MtSoVRCuU1k3r2sj4U1QuK
    - Chat hierarchy (tree, who's talking, per-node pseudocode): https://claude.ai/artifact/MmCKQu8LJNAA2yiyfR3QMn
    - Shared projects: decided, open, build order: https://claude.ai/artifact/RwQovnxVDjT88LwPJpeHyz

    The same pages are saved as HTML in the research folder's `artifacts/` (open in a browser). The
    level-by-level page's prompt data isn't saved; regenerate it with the prompt ladder harness
    (`apps/web/src/lib/services/agentic-chat-v2/prompt-ladder.dump.test.ts`).

## What DJ wants (his intent, in short)

- Chat lives on every page and is about what that page shows. He thinks in a hierarchy: everything
  across projects, or one project, zooming into one thing, and the chat should move up and down it
  in one conversation, searching the graph as needed.
- Calendar and Brief chats should fully work at every level (across projects and within one).
- Projects are becoming collaborative. The chat must know who is talking (person, role, access),
  name who changed what, keep each person's chats private, and give each person their own logs: a
  private and a public "chat log" (replacing the shared Thinking log) and an "agent log". He'd love
  a per-person "what you don't know yet".
- Agents act for people. They are not teammates yet. Assigning work to agents comes later.

## What to do

### 1. Verify the load-bearing claims (code reading; cite file:line for each)

Mark each CONFIRMED, WRONG or UNCLEAR. If wrong, say what is true.

1. Before the 2026-12-04 fix, brief chat loaded the brief but the prompt never rendered it.
2. A `calendar` chat loads only the Workspace id; Today passes the clicked event only as draft text.
3. Project chat cannot see the user's other projects without a tool call.
4. The Members line never marks which member is the user; view-only members get edit tools that fail on save.
5. At Everything, shared projects look like the user's own, and the overdue list includes teammates' tasks.
6. `onto_project_logs` records nearly every change with person, item and before/after, but chat,
   connector and background-run changes all share the `agent_call` source; background runs carry no run id;
   ~6 write paths log nothing.
7. Per-item "who has seen this" is not recorded anywhere durable.
8. Thinking log capture is on for all users, saves near-verbatim unsigned words into one shared doc,
   and follows any session whose owner can edit; START HERE removal reviews go to the teammate.
9. Documents in a project cannot be hidden from one member, so a private log needs its own storage.
10. The live count (20 projects with a Thinking log, 4 shared with an editor, 0 non-owner captures)
    is plausible. Re-count only if you can do it read-only with numbers, never content.
11. Chat sessions are private per user at the database level (the earlier agent found only route
    filters, no policy). This matters: check it hard.
12. Resuming a chat requires the same context type and entity, so "one conversation across zoom
    and lens" is not possible today without a session-model change.

### 2. Attack the model

For each, say whether it holds, what breaks, and what's simpler:

- **Lens as a separate setting** (Work / Calendar / Brief / People) versus just making each existing
  chat kind load the right things. Is the lens real for users or design-doc structure?
- **"Two records, everything else is a view."** Performance at scale, RLS and privacy of each view,
  and whether the views leak private chat activity (for example, a gap view that reveals what a
  teammate asked their chat).
- **Private plus public chat logs.** Do they duplicate the change log and chat history that already
  exist? Who reads a public chat log? Would a signed summary of decisions be enough?
- **"What you don't know yet."** Is it reliable with per-project visits only? Is the per-item
  "last seen" table worth it? Privacy of presence data.
- **One conversation across zoom and lens.** Session model, prompt caching, context size, cost
  (the project prompt is already over its size budget: `prompt-size-budget.test.ts`).
- **Agents as labels, not actors.** Where does that break first: shared projects, the Inbox,
  attribution, future remote agents?
- **The build order.** Is step 1 (capture only the owner's chats in shared projects, START HERE
  reviews to the owner) the right stopgap? What does it break? Are steps 2 and 3 really small?

### 3. Review the uncommitted code

`git status` and `git diff` will show it. Focus on:

- `apps/web/src/lib/services/agentic-chat-lite/prompt/daily-brief-section.ts` (+ test) and its
  wiring in `build-lite-prompt.ts`: correctness, the 9,000-char cap, cost per turn, cache
  behavior, what happens with a stale or partial brief, prompt-injection exposure from brief text.
- `apps/web/src/lib/services/agentic-chat-v2/prompt-ladder.dump.test.ts`: it writes sample rows to
  the production database as the test account and deletes them. Is the cleanup safe on failure?

### 4. Propose the simplest path

What would you build with 20% of the effort that gets DJ 80% of the value? Name what to drop.

## Rules

- Read-only on code and data. Write only your review document.
- Allowed: narrow free tests (`pnpm --filter @buildos/web exec vitest run <file>`), and the prompt
  ladder harness if you need real prompts (free, test account only; it adds and deletes sample rows).
- Not allowed without DJ's explicit OK: any paid model or API call, live chat runs, browser checks
  that send chat messages, database writes, migrations.
- Never sign in or test as DJ or a real user.

## Deliver

1. A review at `docs/technical/reviews/chat-hierarchy-adversarial-review_2026-12-04.md`, with a
   point-in-time banner and links back to the research folder.
2. If you can publish a page (claude-artifacts tools), a one-page visual verdict DJ can scan in a
   minute. Visual beats text for him.

Structure, top to bottom: the verdict in three sentences; the claim table (12 rows: status,
evidence); the model attacks (holds / breaks / simpler); code review findings, most severe first;
the 20% plan; up to four questions for DJ, each with options and your recommendation.

Write for DJ: plain product words ("the chat can't see your other projects", not internal names),
short lines, no em dashes. Separate what you verified in code from what you infer.
