<!-- tasker/176-chat-context-hierarchy.md -->

# 176: The chat's context hierarchy (research, then a design DJ can look at)

**Status:** BUILT 2026-12-05 (ambitious version, all 8 pieces), not committed, not deployed. Paid check done ($0.99). Next: deploy, switch the reach tools on, paid live check, compare real usage before and after. · **Priority:** P1 · **Opened:** 2026-12-04 · **Sibling:** 175 (the fixes that came out of the same review)

**DJ (2026-12-04):** "We need the proper hierarchy so we can chat about multiple things, and so that the agent within the chat can flexibly go up and down the hierarchy of whatever we're talking about. That is the underlying thing that I want to get right."

## Result (2026-12-05)

- Page for DJ: https://claude.ai/artifact/C49Ko9qD5ByuyJLvwmoMSr
- Bench, numbers and limits: [docs/research/chat-hierarchy-bench-2026-12-05/](../docs/research/chat-hierarchy-bench-2026-12-05/README.md)
- Seven approaches raced on 14 questions (196 free runs, a small Claude model standing in for the chat model and for Jev). Lookups per question: today 2.9, a map alone 2.6, the picker alone 0.7, map + picker 0.4, map + open-anything tools + picker 0.3.
- Recommended: one address (the one item the chat was opened on), then a fixed "You are here" frame, the picker told where the chat is and run at every chat button, and four reach tools that are never trimmed. Reading never moves the chat.
- Conversations tested too (2026-12-05, 5 scripted chats, twice): with a picker that follows the thread, follow-ups need about half a lookup even with nothing carried. When it loses the thread, today's project-only carry barely helps (1.22 lookups against 1.53 with nothing); a trail that belongs to the chat and that the picker re-checks was best (0.64). So the trail moves into the lean build.
- DJ said "I love this. Let's do this" on 2026-12-05, then asked for the conversation test. Build not started.
- DJ, 2026-12-05: "Do the ambitious version, but first do the paid rerun." Paid rerun done on deepseek/deepseek-v4-flash with real Jev, $0.99: all three pieces together is 4.5 to 1.4 lookups and 38% cheaper per answer on the chat model alone (about 17% once the picker's own calls are counted, see Speed and cost); the reach tools are the steadiest win; the map alone saves nothing; plain carry that belongs to the chat was the only conversation version with every answer right (46 of 46 against 43 of 46 with nothing carried). Numbers in the research README.
- Build order (by measured value): 1 where-it-sits resolver, 7 reach tools (open, list; search_all_projects and list_calendar_events promoted), 4 carry belongs to the chat, 2 short frame with assignees, 5 per-door check, 3 picker at every door, 8 capture filed by where a message was worked, 6 one address end to end.
- (Answered) lean or ambitious; OK for $1 to $2 to rerun on deepseek/deepseek-v4-flash with real Jev (single questions and conversations); picker for everyone; whether the chat may ever move itself.

## Build status (all 8 pieces BUILT 2026-12-05, nothing committed, nothing deployed)

| #   | Piece                                                                                                                                                                      | State                                                                                                             | Where                                                                                                                            |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1   | "Where does this sit" lookup for any id                                                                                                                                    | BUILT, 38 tests                                                                                                   | `packages/shared-agent-ops/src/ontology/where-it-sits.ts`                                                                        |
| 7   | Reach tools `open_item` and `list_items`, never trimmed, `search_all_projects` in project chats                                                                            | BUILT behind `AGENTIC_CHAT_REACH_TOOLS_ENABLED` (web, default off)                                                | `packages/agentic-chat-runtime/src/tools/reach-reads.ts`, `catalog/definitions/reach.ts`, worker `provider/jev-tool-selector.ts` |
| 4   | Carry belongs to the chat (any project, Everything chats too)                                                                                                              | BUILT, on for every account                                                                                       | `working-set/working-set.ts`, worker `provider/chat-carry.ts`, `chat-carry-access.ts`                                            |
| 2   | Short "You Are Here" block (where the opened item sits, its neighbors, your assigned tasks in a shared project)                                                            | BUILT, zero characters for a solo project with no focus                                                           | `context/you-are-here-frame.ts`, web `prompt/you-are-here-section.ts`                                                            |
| 5   | Check per chat button                                                                                                                                                      | BUILT (fixture tests always on; the free ladder asserts the task level)                                           | `build-lite-prompt.test.ts`, `prompt-ladder.dump.test.ts`                                                                        |
| 3   | Picker for calendar and brief chats, pointed at what the button was on (the event's project and task, the brief's projects)                                                | BUILT, 185 tests. Person chats skipped: the worker gets only counts for a person, no project ids                  | worker `provider/chat-door-anchors.ts`, `chat-workspace-finder.ts`                                                               |
| 8   | A turn that worked only in another project is not filed under this one                                                                                                     | BUILT, 86 tests. Left-out words are not filed anywhere else yet; sub-projects count as other projects             | worker `chat/checkpoint/checkpointCapture.ts`                                                                                    |
| 6   | One address for chat buttons: `openContextChat({ id, kind })` or `{ view: 'calendar' }`. Calendar page has a chat button; the event side panel has "Chat about this event" | BUILT, 61 tests. The send request, saved chat and phone app keep today's fields (the address is turned into them) | web `components/agent/chat-address.ts`, `routes/api/agent/v2/address`                                                            |

Deploy notes:

- Deploy web and worker from the same commit. Turn `AGENTIC_CHAT_REACH_TOOLS_ENABLED=true` on (web) only after the worker is live: a worker that does not know a tool name refuses the turn.
- The picker and the carry are on for every account (2026-12-05, DJ's call). `AGENTIC_CHAT_CONTEXT_FINDER_CHAT_USER_IDS` and `AGENTIC_CHAT_CARRY_USER_IDS` are no longer read; delete them from Railway whenever, a value left there does nothing.
- Checked 2026-12-05: web `check` 0 errors across 9,288 files; runtime and worker type checks clean; 1,066 tests pass across the touched areas (shared ops 38, runtime 361, worker 440, web 227).
- Checked live and free on the test account: `open_item` and `list_items` against the real database (`REACH_LIVE=1`, `apps/web/src/lib/services/agentic-chat-v2/reach-tools.live.test.ts`), the frame at the task level (the ladder), the address endpoint and the calendar page button in a browser.
- NOT checked: any real chat with the AI using the new pieces (needs a paid live check after deploy, DJ's OK each time); the shared-project assigned list and the event side-panel button on real data (the test account has neither a teammate nor events); capture leaving out other-project turns on real chats.
- Known limits: person chats do not point the picker (the worker only gets counts); `list_items` under one project is about 20 to 25 database reads in parallel waves; a turn that worked only in another project is left out of capture and not filed anywhere else; the calendar chat button is hidden on phones (the header was fitted to 360px).
- Open decision after a live check: drop the per-kind lookup tools that `open_item` and `list_items` cover. The measured saving came from replacing them, and this build only adds.

## Speed and cost (2026-12-05)

No before-and-after on live chats exists yet: nothing is deployed. Two sets of numbers do exist.

**Measured in the paid test** (questions that need to reach outside what the chat was opened on, 28 runs each):

| Per answer                         | Before  | With all the pieces | Change            |
| ---------------------------------- | ------- | ------------------- | ----------------- |
| Lookups                            | 4.5     | 1.4                 | 70% fewer         |
| Times the chat model is called     | 3.1     | 1.9                 | about 1 fewer     |
| Seconds (chat model only)          | 6.8     | 5.0                 | 26% faster        |
| Cost, chat model only              | $0.0019 | $0.0012             | 38% cheaper       |
| Cost with the picker's calls added | $0.0019 | $0.0016             | about 17% cheaper |
| Answered with no lookup at all     | 0 of 28 | 10 of 28            |                   |

Follow-up messages: 46 of 46 right with the new carry, 44 of 46 with the old carry, 43 of 46 with nothing carried.

**Real chats, 2026-11-14 to 2026-12-05** (269 messages, `node apps/web/scripts/chat-usage-baseline.mjs`, free and read-only; snapshot in `docs/research/chat-hierarchy-bench-2026-12-05/real-usage-before-2026-12-05.json`):

| Per message                          | Real number                                                                  |
| ------------------------------------ | ---------------------------------------------------------------------------- |
| Cost                                 | $0.007 typical, $0.012 average                                               |
| Times the chat model is called       | 2 typical, 3.1 average                                                       |
| One call of the chat model           | 2.1 s typical, 14 s at the slow end                                          |
| Chat model time                      | 5.6 s typical, 11.8 s average                                                |
| The picker                           | $0.0005 and 1.6 calls a message, 0.2 to 0.3 s a call (about 4% of a message) |
| Messages that already had the picker | 217 of 269 (81%)                                                             |
| All chat model spend in the 21 days  | $3.66                                                                        |

**Projection (a guess, not a measurement):**

- Speed: one avoided call of the chat model is about 2 seconds. Questions that reach outside the chat should be 1 to 2 seconds faster. Ordinary messages stay about the same.
- Cost: no meaningful change to the bill. Overall average maybe 5 to 10% cheaper; 15% of $3.66 is about 50 cents in three weeks.
- Quality is the larger change: follow-ups keep the thread, and calendar and brief chats stop starting from zero.
- Removing the two account lists changes little for existing traffic (81% of messages already had the picker).

**Why the real gain will be smaller than the test:** the test only asked questions that need to reach outside the chat; the test replaced the old lookup tools and the build adds the new ones beside them (about 3% more sent per call); real messages are about five times bigger than the test's.

**Two things the test got wrong, found afterwards:**

- The "38% cheaper" left out the picker's own calls (about $0.0004 a message in the test, $0.0005 in real chats).
- The paid test ran on `deepseek/deepseek-v4-flash`. Production's chat model is `deepseek/deepseek-v4.1-flash` (set by `AGENTIC_CHAT_OPENROUTER_MODEL` on Railway; 690 of 837 real passes, with `openai/gpt-6-luna` on 141). The ranking of the approaches should carry over; the dollar figures are for the older sibling.

**To get the real answer:** a week or two after deploy, run `node apps/web/scripts/chat-usage-baseline.mjs --days 14` and compare with the snapshot. Free.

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
