<!-- tasker/176-chat-context-hierarchy.md -->

# 176: The chat's context hierarchy (research, then a design DJ can look at)

**Status:** OPEN, nothing built. Research and design first. · **Priority:** P1 · **Opened:** 2026-12-04 · **Sibling:** 175 (the fixes that came out of the same review)

**DJ (2026-12-04):** "We need the proper hierarchy so we can chat about multiple things, and so that the agent within the chat can flexibly go up and down the hierarchy of whatever we're talking about. That is the underlying thing that I want to get right."

## The question

How should BuildOS build what a chat knows, so one conversation can be about several things at once and the AI can move up (everything), down (one project, one task, one document, one event) and sideways (another project) without the person starting over?

This is the thing the 2026-12-04 work kept circling. The day started as "move the chat button", grew into a zoom-and-lens model, and an adversarial review cut it back. The fixes are in 175. This tracker is the part that was never designed properly.

## Read first

- Review: [chat-hierarchy-adversarial-review_2026-12-04.md](../docs/technical/reviews/chat-hierarchy-adversarial-review_2026-12-04.md) (what is true today, with file and line)
- Research folder: [docs/research/chat-hierarchy-and-shared-projects-2026-12-04/](../docs/research/chat-hierarchy-and-shared-projects-2026-12-04/README.md) (the earlier model; parts of it are wrong, the review says which)
- `docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md` and `docs/architecture/CONTEXT_FINDER_2026-09-22.md`
- `AGENTS.md`: no paid runs without DJ's OK, test account only, never decide meaning with regex

## What exists today (verified 2026-12-04)

**Where a chat is, is stored in four places that overlap.**

- The chat's kind and item (`chat_sessions.context_type`, `entity_id`): Everything, one project, calendar, brief.
- A focus inside a project (one task, doc, goal), sent each message and kept in the chat's saved settings.
- A person focus, which rides on an Everything chat and is added after the user's message.
- For calendar chats, the clicked event id.

**What each kind loads up front** (sizes from the free harness, `apps/web/src/lib/services/agentic-chat-v2/prompt-ladder.dump.test.ts`):

| Chat                         | Loads                                                                                                                        | Tools |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----- |
| Everything                   | project list, pressing work, recent chats, Workspace shelf, projects someone else owns                                       | 71    |
| One project                  | the project, up to 18 tasks and 20 docs, events, members and your role, parent and sub-projects, your other projects by name | 83    |
| One task or doc in a project | the project, plus that item in full                                                                                          | 83    |
| Brief                        | the brief's top half                                                                                                         | 71    |
| Calendar                     | Everything's list plus two weeks of BuildOS events and the clicked event                                                     | 71    |
| Person                       | Everything, plus the person after the user's message                                                                         | 71    |

**Three other systems already decide context, and the earlier research ignored all three.**

- **The context finder** picks which records matter for each message and shows them as "Working from" chips (`packages/agentic-chat-runtime/src/context-finder/`, `apps/worker/src/workers/agentic-chat/provider/chat-context-finder.ts`). It runs for project and Everything chats, never for calendar or brief chats.
- **The working set** carries what a turn used into the next turn, per project (`packages/agentic-chat-runtime/src/working-set/working-set.ts`). This is already "chat about several things".
- **Tool narrowing** picks which of the 71 or 83 tools ride each message.

**A chat can already change where it is, three ways.** Creating a project or moving a task mid-chat moves it; the "Continue in project" button moves an Everything chat into a project; focusing an item inside a project keeps the chat. A send whose place does not match the saved one is refused. The chat window starts a new chat whenever the person picks a different place.

**Costs to design around.**

- Tools are about 88% of what each message sends. The page-specific context is small.
- Moving between Everything and a project changes the tool list, so the next message is full price.
- After 8 messages the AI keeps a 420-character summary and the last 4 messages. "Same conversation" is mostly what stays on screen.
- Auto-capture files a chat's words under the project the chat is in when it runs. A chat that moves between projects would have earlier words saved under the later one. This must be solved before any chat can move between projects.
- History and "recent chats in this project" list a chat under the last place it visited.

## What to work out

1. **One address.** Can "where this chat is" be one structure (place in the tree, plus the things in view) that replaces the four overlapping fields? What would the chat row, the request, and the cache key look like?
2. **The frame rule.** At each level, what is loaded in full, what is a one-line frame (parent, siblings, children), and what is left to tools? Measure each option with the harness, in characters and tokens.
3. **Several things at once.** How do the fixed frame, the per-message finder and the carried working set fit together? Today they were built separately. Which one owns "the three things we are talking about"? Should a person be able to pin things (a task, a doc, an event) into a conversation?
4. **Reach or move.** When does the AI just read across (possible since 175), and when does the chat itself move? If the AI can move it, the move must arrive as a structured choice (a tool call or a field), never by reading the message with patterns.
5. **Up as well as down.** Down exists (Everything into a project, a project into an item). Up and sideways do not. What breaks: the tool list, the cache, the saved place, the finder, the working set (it is per project)?
6. **Words follow the place they were said.** A capture rule that files by where each message was said, so moving is safe in shared projects.
7. **Where a traveling chat is listed** in History and in a project's recent chats.
8. **Calendar, brief and person as views of the same tree**, not separate kinds: a calendar chat is Everything through time, a project calendar is one project through time, a brief is Everything on one day. Does that hold, and does the finder then run for them too?
9. **Shared projects.** Whatever the address is, it must carry who is asking (175 added the role) and load assignees so "my tasks" is right without a lookup.
10. **Other doors.** The iPhone app (`apps/mobile/src/lib/chat/context.ts`) and the outside connector have their own idea of context. What must stay the same across all three?
11. **Proof.** The paid test harness always sends no focus and no person, so focused chats cannot be proven there. What is the smallest set of free checks (the ladder) and paid scenarios that would catch a level silently losing its context again? Brief chat was broken for three months without anyone noticing.

## What to hand back

1. **A page DJ can look at** (visual first, he will not read a long document): the tree, what loads at each node today, and the proposed version beside it, using real prompts from the harness.
2. **One recommended address model**, with what it replaces.
3. **A build order** where each step ships on its own and says what the user gets. Lean and ambitious versions, two sentences each, so DJ can pick.
4. **What it costs**: tokens per message at each level, before and after.
5. **Up to four questions for DJ**, each with options and a recommendation.

## Rules for whoever picks this up

- Research is read-only on code and data. The free harness is allowed (test account only).
- No paid model calls, live chat runs or database changes without DJ's explicit OK.
- Check the earlier research's claims against the review before leaning on them.
- Write for DJ in plain product words. No em dashes.

## Out of scope (parked by the review)

A lens control in the chat header, private and public chat logs, a per-item "last seen" table, agents as teammates. Wake them only if this design needs one.

## Exit

DJ has looked at the design page and picked a version. The build then gets its own tracker, or continues here.
