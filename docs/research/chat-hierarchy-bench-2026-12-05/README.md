<!-- docs/research/chat-hierarchy-bench-2026-12-05/README.md -->
<!-- doc-status: point-in-time -->

> **Point-in-time document.** Written 2026-12-05; describes the state of the system at that
> moment. It is not a current reference. Verify against code before acting on anything here.

# Chat hierarchy bench (research for tasker 176, 2026-12-05)

Tracker: [tasker/176-chat-context-hierarchy.md](../../../tasker/176-chat-context-hierarchy.md).
Page for DJ: https://claude.ai/artifact/C49Ko9qD5ByuyJLvwmoMSr (source:
[artifacts/chat-hierarchy-test-results.html](artifacts/chat-hierarchy-test-results.html)).

## What was tested

A made-up BuildOS account (11 projects, 3 nested under one parent, 1 shared, 337 tasks, 133
documents, a brief, a calendar, 8 people) and 14 questions that each need a move up, down or
sideways from a specific chat button. Seven ways of giving the chat its bearings were raced,
twice each (196 runs).

| Approach                  | What it is                                                              | Lookups per question | Chars sent per answer |
| ------------------------- | ----------------------------------------------------------------------- | -------------------- | --------------------- |
| Today                     | The shipped prompt format and about 30 lookup tools by their real names | 2.89                 | 98K                   |
| Add a map                 | Plus a "You are here" block (tree, where this sits, how to move)        | 2.57                 | 96K                   |
| Map + neighborhood        | Plus one line per neighbor of the opened item (links, siblings)         | 2.36                 | 91K                   |
| Map + open-anything tools | The map and 4 tools that work on any id at any level                    | 2.14                 | 64K                   |
| Add the picker            | Today plus Jev's job done first, from where the chat is, at every door  | 0.68                 | 47K                   |
| Map + picker              | Both                                                                    | 0.43                 | 43K                   |
| All three                 | Map, open-anything tools, picker                                        | 0.32                 | 28K                   |

Every approach got every answer by the phrase check, so the bench measured effort, not accuracy.
One "correct" answer was wrong on reading: a "Today" run in the shared project listed teammates'
tasks as the user's week.

## Second test: conversations (what to carry between messages)

5 scripted conversations (4 to 6 messages), run twice, on top of the lean plan (map + picker,
today's tools). History follows production: every message until there are 8, then a 420-character
summary plus the last 4. Two picker strengths: it reads the recent thread (what real Jev is given),
or it understands only the newest message (the bad case for "is that blocked?").

| Carry                     | What it is                                                            | Lookups per follow-up, picker follows the thread | Picker loses the thread | Tokens carried |
| ------------------------- | --------------------------------------------------------------------- | ------------------------------------------------ | ----------------------- | -------------- |
| Nothing                   | The thread only                                                       | 0.67                                             | 1.53                    | 0              |
| Today's carry             | Last two messages' records in full; one project, project chats only   | 0.67                                             | 1.22                    | 257            |
| Carry belongs to the chat | The same, for any project, kind and door                              | 0.53                                             | 0.81                    | 534            |
| Trail only                | One line per thing touched, with where it sits, for the whole chat    | 0.64                                             | 0.92                    | 278            |
| Trail + picker decides    | The trail, and trail items are always candidates the picker re-scores | 0.42                                             | 0.64                    | 264            |

36 follow-up messages per row. Every answer passed the phrase check. The gap between the last row
and "carry belongs to the chat" is inside run-to-run noise (per-run values in
`bench/summary-multi-combined.json`); both clearly beat today's carry and nothing.

What it changes in the plan: carry moves into the lean build, belongs to the chat instead of a
project, covers every door and kind (events too), and is a trail the picker re-checks. Already in
the code today: `working-set.ts` (per project, six kinds, finder only), the picker's
`recent_conversation` (six turns), and `LastTurnContext.entities` (ids from the last message only).

Rerun: `node multi.mjs --tag multi-haiku` and `node multi.mjs --picker blind --tag multi-haiku-blind`,
then `node summarize-multi.mjs <tag>`.

## Paid check on the real model (2026-12-05, approved by DJ, $0.99 spent)

Same tests on `deepseek/deepseek-v4-flash` with production provider routing and real Jev
(`typesafe/jev-1.13`) as the picker, through `bench/paid.mjs` (`BENCH_DRIVER=openrouter`).
About 540 chat runs and 517 Jev calls. Jev: 113 ms p50, 222 ms p95, about $0.0002 a call.

| Single questions (28 runs each) | Lookups | Cost each | Seconds |
| ------------------------------- | ------- | --------- | ------- |
| Today                           | 4.46    | $0.00186  | 6.8     |
| Add a map                       | 5.11    | $0.00219  | 8.8     |
| Map + neighborhood              | 4.11    | $0.00189  | 7.2     |
| Map + open-anything tools       | 3.14    | $0.00138  | 5.4     |
| Add the picker                  | 2.18    | $0.00153  | 5.9     |
| Map + picker                    | 2.36    | $0.00164  | 5.7     |
| All three                       | 1.36    | $0.00116  | 5.0     |

| Conversations, per follow-up (36 each) | Lookups | Right    | Cost each |
| -------------------------------------- | ------- | -------- | --------- |
| Nothing carried                        | 3.22    | 43 of 46 | $0.00185  |
| Today's carry                          | 2.42    | 44 of 46 | $0.00158  |
| Carry belongs to the chat              | 1.67    | 46 of 46 | $0.00145  |
| Trail only                             | 2.22    | 46 of 46 | $0.00165  |
| Trail + picker decides                 | 2.61    | 45 of 46 | $0.00178  |

What it changed:

- The plan holds with smaller gains than the stand-in showed: all three is about 70% fewer
  lookups and 38% cheaper per answer.
- The reach tools are the steadiest win (a quarter cheaper with no picker), so they are built first.
- The map alone saves nothing on the real model, long or short. It stays, short, because the
  tools need ids and "my tasks" needs assignees.
- Real Jev (through this bench's quick port of the finder questions, not production's packets)
  loaded ten unrelated records on 5 of 14 questions. "Trail + picker decides" lost to plain carry.
- Also tried and dropped: a stricter picker (full tier at 0.7 or more) and a shorter frame.
  Neither was better (`frame_lite`, `lite_scout`, `paths_lite`, `paths_lite_scout` in
  `summary-deepseek.json`).

## Limits

- A small Claude model (`claude-haiku-5-5`, through headless Claude Code) stood in for the chat
  model (`deepseek/deepseek-v4-flash` in production) and for Jev. Both stand-ins are stronger than
  the real thing. No OpenRouter spend, no production data, no code changed.
- The stand-in made one lookup per pass. Production batches up to four reads.
- The first test is one message per chat. The second test covers conversations, with 5 scripts only.
- Tool names and what results say about the hierarchy follow the code on 2026-12-05. Search is a
  simple word match.

## Findings from the code (verified by three read-only passes)

- No chat tool returns an item's parents in one call, and none takes an id of unknown kind
  (`get_entity_relationships` and `search_ontology` exist but only the outside connector gets them).
- Task lists and searches return the project only: no goal, plan, milestone or assignee.
- Jev trims tools per message (87,711 to 20,835 schema chars in production, 2026-11-16 to 11-30).
  The "tools are 88% of a message" figure is the untrimmed list. There is no always-kept set of
  tools for moving around.
- A project chat has no search across projects (`search_all_projects` is Everything chat only).
- The context finder runs in project and Everything chats, for allowlisted accounts. It never
  runs for brief or calendar chats, and from inside a project it sees that project and its direct
  parent only.
- The working set is stamped with one project and discarded when the project changes.
- Where a chat is lives in four places: `context_type` + `entity_id`, `projectFocus`,
  `knowledgeFocus`, and a calendar event id. There is no field for a folder, file, table or org.

## Recommendation (see the page for the visual version)

One address (the one item the chat was opened on, or nothing for Everything), and three layers
built from it: a fixed frame, the picker told where the chat is and run at every door, and four
reach tools that are never trimmed. Reading never moves the chat.

## Rerun

Free (uses the local Claude Code login, not OpenRouter):

```
cd docs/research/chat-hierarchy-bench-2026-12-05/bench
node run.mjs --reps 2 --concurrency 5 --tag haiku   # about 6 minutes
node summarize.mjs haiku
node build-page.mjs haiku                           # writes index.html
```

| File                                     | Job                                                                   |
| ---------------------------------------- | --------------------------------------------------------------------- |
| `world.mjs`                              | The made-up account                                                   |
| `scenarios.mjs`                          | The 14 questions and the 7 approaches                                 |
| `context.mjs`                            | What the AI is told at each door (today's format, the map, the frame) |
| `arms.mjs`                               | The two tool sets                                                     |
| `scout.mjs`                              | The picker stand-in (two stages, same thresholds as the real finder)  |
| `mcp-server.mjs`                         | Serves a tool set to the stand-in model and logs every call           |
| `summary-haiku.json`, `scout-cache.json` | Results of the 2026-12-05 run                                         |

Paid rerun (needs DJ's OK each time): `BENCH_DRIVER=openrouter node run.mjs --reps 2 --tag deepseek`
and `BENCH_DRIVER=openrouter node multi.mjs --tag multi-deepseek`. The driver stops at
`BENCH_SPEND_CAP_USD` (default 2.5), tracked in the gitignored `paid-ledger.json`.
