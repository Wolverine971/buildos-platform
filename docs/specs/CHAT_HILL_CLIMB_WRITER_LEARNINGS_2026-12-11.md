# Chat hill climb: what one writer taught us (2026-12-11)

Source: the chat history of BuildOS's most active new user this fall, a script writer for a civic
YouTube channel. She signed up 2026-11-14 from the Story-Driven Content Craft skill page, sent 52
messages over 10 working chats in two weeks (English, then mostly Portuguese), then went quiet on
2026-11-27. She is called "the writer" here. **This repo is public: never put her name, email,
employer, channel, or her script text into this repo, fixtures included.** Build fixtures with
the same shape (lengths, language mix, timing) using synthetic text.

Six research passes went through her chats, the turn and tool records, the model usage log, and
the code. Raw findings live outside the repo. This spec turns them into parts we can ship one at a
time and measure, so each round makes chat a little better (hill climbing).

## The one-paragraph story

She came for the story skill, and the chat dropped it on her very first message. She still loved
the section-by-section rewrites ("Excellent. Now, do the same, here"). But the assistant forgot
the text she pasted after a few turns and filled the gap from its own memory, which mixed up two
different real people. It added "story" details that weren't true, told her saves failed when they
had worked (and hid its real answer behind that message), dropped raw system notes into her chat,
answered her Portuguese in English, and couldn't say who makes BuildOS or whether it's free. She
kept her master script outside BuildOS and pasted it back in to sync. On her last visit, the brief
and the project's next step told her to do things she had finished a week earlier.

## Part 0. The hill (scoreboard)

Every part below has a number. Most are free read-only SQL or free unit tests. Run the free ones
weekly (script to build: `apps/web/scripts/chat-hill-climb-scoreboard.mjs`, read-only, prints the
table). Her baseline is the starting point.

| # | What we measure | How (free unless marked) | Her baseline | Target |
|---|---|---|---|---|
| 1 | Skill launches that actually load the skill | turns with `request_payload.requestedSkillId` set vs `request_payload.skillPreload.skillId` equal to it | 0 of 1 | 100% |
| 2 | Turns where a skill page user's skill is active | user-message `metadata.skill_preloaded_id` = their `signup_source` skill | 0 of 52 | most turns in that project |
| 3 | Share of the user's earlier pasted text the model could still see | offline replay of `history-composer` over stored history | well under half on long chats (8+ messages) | latest paste always whole |
| 4 | False "unfinished" replies | `mutation_unfulfilled` turns where every approved write succeeded | 2 of 2 | 0 |
| 5 | Phantom "Didn't finish" strips | "Finish it" sends where the previous turn's writes all ended in success | 1 | 0 |
| 6 | "Unsupported parameter: content_source" errors | `chat_tool_executions.error_message` | 1 | 0 |
| 7 | System notes inside a user's working chat | messages with `metadata.source = 'agent_run_context'` in sessions whose `chat_type` is not agent run | 2 | 0 |
| 8 | Empty review chat shells | `chat_sessions` from project review with 0 messages | 61% of all sessions (60 days) | 0 |
| 9 | Re-paste rate | user messages over 500 chars whose lines mostly repeat an earlier message by the same user (line overlap, a structural text check, not meaning) | 8 of 23 long pastes | under 10% |
| 10 | Chats with real work but no project | 5+ turns in a `project_create` chat with 0 tool calls | 1 (16 turns, nothing saved) | 0 |
| 11 | Reply language matches the user's own words | paid judge on a replay set (needs DJ OK) | about 4 misses in 26 | 0 |
| 12 | Facts introduced by rewrites with no source | paid judge on a golden set of her caught and uncaught errors (needs DJ OK) | 3 caught, 8+ uncaught | 0 |
| 13 | "What are you / is it free" answer correct | free prompt test + paid 12-run check (about 4 cents, needs DJ OK) | wrong on maker, price, calendar/email | all right |
| 14 | Brief and next step are current | offline: open tasks whose subject already got a saved edit | 3 of 3 brief bullets stale | 0 |

Note: `chat_turn_runs.first_skill_path` and `first_lane` look like skill tracking but nothing has
written them since 2026-09-22 (writer deleted in 6660f80ce). They are null for every user. Either
write `first_skill_path` from `skillPreload.skillId` at admission or remove them from dashboards.

Paid checks follow the repo rule: each run needs DJ's explicit OK, with scope, model and cost
stated. Until approved they are reported as "not run".

## Part 1. Skills that actually load and stay on

**What happened.**
- The skill page's "Try in BuildOS" sent `requestedSkillId = story_driven_content_craft` correctly.
- Her first message went out as a "new project" chat. `resolveWorkerSkillPreload` returns null for
  that chat type before it checks the launched skill
  (`apps/web/src/lib/services/agentic-chat-v2/worker-turn-preparation.server.ts:1517`, launch
  check at 1525).
- The skill is saved on the chat only if it was used that turn (around line 1434), so it never came
  back. Nothing stores a skill on a project, so her other 9 chats started without it.
- A different skill (short-form hooks, built for TikTok-length video) loaded 3 times instead. It was
  picked by a keyword regex (`apps/web/src/lib/services/agentic-chat/tools/domains/domain-sensing.ts:182`)
  that fired on the word "write" inside a transcript she pasted. This breaks the repo's
  no-regex-for-meaning rule.
- The worker lane (all her turns) has no skill tools and no skill list in its prompt, so the
  assistant couldn't name or load skills, and never told her they exist.
- Without the skill, the assistant gave advice that contradicts the skill and its source videos
  (put the host's name first; the skill says what and why first, then who). She caught it by
  quoting the source creator.

**Fixes, in order.**
1. (S) Check the launched skill before the project-create guard, allowing skills that use no tools.
   Always save `launch_skill_id` on the session when the id resolves. Update the test at
   `worker-turn-preparation.test.ts:3384` that currently locks the drop in.
2. (M) Skills stick to the project. Store an active skill id on the project (set by launch or by a
   UI action). Admission reads it next to the session's launch skill. When a launch chat creates a
   project, copy the skill onto it.
3. (M) Show it. A small "Story craft is on" label in the chat header with an off switch, driven by
   `request_payload.skillPreload`, not by `skill_load` tool rows (which the worker never makes).
4. (M) A worker-safe `list_skills` / `use_skill` tool pair: returns ids and one-line descriptions,
   and sets the project's active skill as a structured action. This lets "what can you do" mention
   real skills and lets users switch by name.
5. (S/M) Retire the keyword gate for writing and marketing skills. They load from a launch, the
   project setting, or the tool, nothing else.
6. (S) Tighten the skill text itself
   (`apps/web/src/lib/services/agentic-chat/tools/skills/definitions/story_driven_content_craft/`):
   "host introduction comes after what and why" and "never merge two people or events into one
   beat; ask before linking stories".

**Lean vs ambitious.** Lean is 1 + 3 + 6 (a day or so). Ambitious adds 2, 4 and 5: skills become a
property of the project you can see and change, chosen by name, never by keyword.

**Measure.** Scoreboard rows 1 and 2. Free unit tests: a project-create turn with a launched skill
preloads it and saves it; the next turn in a project chat with no id still preloads it; after fix
2, a brand-new chat in the same project preloads it. Paid (needs OK): replay her first two turns
with and without the skill, judged on a structured checklist (host placement, first broken step
named, beat map present).

## Part 2. Don't forget what the user pasted

**What happened.** Once a chat reaches 8 messages, history keeps only the last 4 and cuts each to
1,200 characters, except the assistant's latest reply, which stays whole
(`apps/web/src/lib/services/agentic-chat-v2/history-composer.ts:21-25`). Her sections were 1,700 to
5,300 characters. By the turn where the wrong name appeared, her pasted section was gone entirely
and the assistant's own version was cut just before the child's name. The note "Earlier messages
summarized: N" claims a summary that doesn't exist, so the model didn't know what it was missing.
Result: the assistant's version (errors included) became the only "source", and she re-pasted text
8 times (about 26,000 characters).

**Fixes.**
1. (S) Keep the latest long user message whole, like the latest assistant reply. Raise the cut for
   user messages generally.
2. (S) Replace "Earlier messages summarized: N" with an honest note that names what was cut and
   says "don't rewrite text you can't see; reload it or ask".
3. (M) A long paste becomes the chat's working text (`chat_turn_runs.input_artifact_id` already
   exists) or a one-click "Save as draft in this project". Later turns see the current version,
   not a clipped copy.
4. (M) Opening a project chat offers "Continue: <last chat>" instead of always starting blank. Every
   one of her 10 chats started with zero history.

**Measure.** Row 3 and row 9. Free fixture test in `history-composer.test.ts` with a synthetic
chat shaped like hers: a 4,500-character paste, then 4 more turns; assert the paste is fully
visible on the next turn.

## Part 3. Rewrites keep the facts true

**What happened.** Three errors she caught, none from a web search:
- Mixed-up victims: caused by Part 2's memory loss in a chat with no project attached (so the
  correct working draft was out of reach). The model filled a name from its own memory.
- An invented claim ("the city knew and she didn't"): added during a "make it more of a story"
  rewrite that saved straight into her working draft. The same edit invented about 8 more details
  and deleted both of her careful "this didn't prove" limits. Most of those are still in the saved
  draft. The second model that checks every document edit approved it, because its prompt
  (`apps/worker/src/workers/agentic-chat/provider/review/mutation-batch.ts:46-90`) checks scope
  and targets, not facts in rewritten prose.
- Two separate actions blended into one: a careless paraphrase in its "what I changed" note.

Twice it told her "I kept every fact intact" with nothing checking that. All bad replies came from
the cheap writing model (deepseek-v4.1-flash). Neither the chat prompt nor the skill has a "keep
facts intact" rule.

**Fixes.**
1. (S) A plain prompt rule in `situational-rules.ts` and the skill: a story edit may change order,
   rhythm and wording. It may not add a name, date, number, cause, time order or motive that isn't
   in the user's text or a cited source, and may not drop a stated limit. New facts are proposed
   separately and marked "needs a source". Never claim "kept every fact" unless fix 2 checked it.
2. (M) A fact check on document edits, done on structured output: the edit checker fills
   `introduced_claims: [{quote, support: user_text | document | web_source | none}]` and
   `removed_limits: [{quote}]`. Code checks each quote appears word for word in the new or old
   text. If the user asked for a style edit and any claim has `support: none`, the edit goes back
   for revision. The model judges meaning; code only checks quotes.
3. (M) "What I changed" under rewrites that stay in chat: a small `report_text_changes` tool with
   `[{kind: wording | new_fact | removed_fact, quote}]`, quotes checked by code, new facts shown as
   chips the user can scan.
4. (L) A facts list per project, built on `record_knowledge` (which already stores claim, URL and
   quote). Facts the user pastes or approves are loaded for edits and for the checker. The current
   "Research Log" document holds only search queries (600-char cap, findings saved only when a
   result has an `answer` field, `packages/agentic-chat-runtime/src/loop/research-capture.ts`), so
   turn it into "facts with sources" or stop creating it.

**DJ's call (costs money):** send long rewrites to a stronger model than flash, routed by
structured signals (a writing skill active, or an edit over N characters). Recommendation: ship
fixes 1 to 3 and Part 2 first, measure row 12, then decide.

**Measure.** Row 12: a synthetic golden set shaped like her errors (a two-victim story, a hedged
claim, two separate actions), scored by exact quote match on the checker's structured output.
Paid, needs OK. Free: unit test that the checker's quote validation rejects a quote not present in
the new text.

## Part 4. Honest save receipts

**What happened.** Every save she asked for actually landed. What hurt was BuildOS saying
otherwise:
- Both "Some requested work is still unfinished" replies were false alarms. The edit checker wrote
  its own checklist and added items no write could ever prove: a "save to knowledge" step she never
  asked for (knowledge saves aren't counted, `packages/agentic-chat-runtime/src/loop/write-ledger.ts:105`),
  and a field called `state` when the real field is `state_key`
  (`turn-contract.ts:301-331`).
- The canned message **replaced** the model's real answer
  (`apps/worker/src/workers/agentic-chat/provider/turn-provider.ts:818-824`), against the rule in
  `turn/terminal-text-integrity.ts:30` that receipts go under the answer, never instead of it. So
  she never saw the bill sponsor research she asked for, though it had worked.
- The text is jargon ("create entity", "Done: 0 of 1 creation") and English only. "Created
  document: X" showed twice because linking a doc to a task is logged as creating it
  (`write-ledger.ts:86`).
- Pasting text to save it into an existing document always fails once, still true today: the
  pre-approval preview (`apps/worker/src/workers/agentic-chat/provider/document-edit-preview.ts`)
  sends raw arguments, skipping the cleanup that removes `content_source` (only applied at execution,
  `mutations/argument-normalizers.ts:95-103`). The retry saves, but the end-of-turn database check
  still counts the failed attempt as owed, which raises the "Didn't finish from earlier" strip. When
  she clicked "Finish it", the model guessed what was owed and pasted the wrong section over the one
  she had just given it.

**Fixes.**
1. (S) Never swallow the answer. Show the model's reply, then one plain line under it, in the
   user's language: "Saved the script edit. I couldn't confirm: saving the sponsor facts."
2. (S) Quick ledger fixes: `state` alias to `state_key`, log task-document links as "linked",
   count `record_knowledge`.
3. (M) Make the checker's checklist provable: reject outcomes no tool in the approved batch can
   produce and field names the tool can't write, at approval time.
4. (S) Run the same argument cleanup before the preview. Plus a new migration (rehearse with
   `pnpm db:rehearse`) so a later successful write to the same doc pays off an earlier failed one,
   and routing-only fields like `content_source` never become "required".
5. (S) "Finish it" sends a structured action carrying exactly what is owed, not an English sentence
   the model has to interpret.

**Measure.** Rows 4, 5, 6. Free unit fixtures built from synthetic copies of her two receipt turns
(assert "done" with 1 Created and 1 Linked); free worker test calling the preview with
`content_source` set (assert previewed, not rejected); free SQL rehearsal of fail-then-retry
leaving no pending strip.

## Part 5. Suggest an edit to one section, let me approve

**What happened.** Her whole job was "rewrite this section, I'll approve it, then the next".
`update_onto_document` saves immediately, and the approve-first card (`propose_document_changes`)
needs 2 or more documents (`proposals.ts:170`). So the model invented separate "polished draft (for
approval)" documents for three sections, never merged them back, and she merged by hand outside
BuildOS and pasted the whole 13,500-character script back. That plain-text paste wiped every
heading, after which section lookups failed and every turn re-read the whole script.

**Fixes.**
1. (M, lean) "Ask me before changing this doc": a per-document switch (a UI action, so a structured
   signal) that turns any edit into a card showing before and after of just the changed section,
   with Save and Discard. Most parts exist: the preview already computes exact changed lines, the
   shared-document confirm card already holds a change for a click, `DocumentComparisonView.svelte`
   already shows word-level differences. Also let `propose_document_changes` accept a single
   document.
2. (M) Before a whole-document replace from a paste, show the difference card ("3 sections changed,
   headings will be lost") and keep the old headings where section titles line up.
3. (L, ambitious) Suggestion mode inside the document: tracked changes per section, accept or reject
   each, and an "approved" state per section (her boss approves scripts in a weekly meeting). This
   removes the need for separate "for approval" documents entirely.
4. (M) Import from Google Docs with formatting, so syncing never means pasting.

**Measure.** Row 9 (re-paste rate) is the honest signal. Free: count "for approval" documents
created next to an existing working draft in the same project.

## Part 6. Keep the chat clean

**What happened.**
- **System notes in her chat.** When a project goes quiet, BuildOS rewrites its START HERE summary.
  Edits that remove lines become a review card. Clicking "Chat" on that card reused her working chat
  (`apps/web/src/lib/server/agent-run-chat-session.service.ts:349-354`) and inserted raw markdown
  ("Run status: proposal_ready, Scope mode: read_write, Allowed ops..., Tokens: 0 Cost: $0") as an
  assistant message. Twice; both times she abandoned that chat within 5 minutes. She also got 18 of
  these review cards in 13 days (18 of the 25 created across all users in 60 days).
- **Leaked reasoning.** A chat opened from "Start a new project" had no project, no access to her
  script, and no path for "this isn't a new project". She worked 16 turns there with zero tool
  calls; none of it reached her draft. On a retry with no hidden reasoning, the model echoed its
  setup instructions ("not a commission to create... no project in scope yet") into the reply
  (prompt text at `apps/web/src/lib/services/agentic-chat-lite/prompt/build-lite-prompt.ts:1225,1984,1989`).
- **Empty review chats.** The nightly project review creates a chat it never writes to: 61% of all
  chat sessions in the last 60 days. Hidden from users, but they pollute every count we look at.

**Fixes.**
1. (S) Review runs never write into a working chat. Open a separate chat and render the run as a
   short card in plain words (no ids, ops or token counts). Ambitious: no review card for START HERE
   at all; apply quietly with an "Updated from this chat. Undo" line on the project.
2. (S) Give the project-create prompt a real path: "if this isn't a new project, help directly and
   offer to open one of their projects" (with their project list). Keep reasoning on for retries.
3. (M) A structured `open_existing_project` choice the model can call. Once a user has projects,
   demote "Start a new project" on the chat start screen.
4. (S) Create the review chat only when the review writes a message, or archive it empty at the end.

**Measure.** Rows 7, 8, 10. Free unit test: creating an agent-run chat with a parent session
inserts nothing into the parent.

## Part 7. Reply in the user's language

**What happened.** No prompt anywhere says which language to reply in. About 4 of her 26 Portuguese
instructions got English back, mostly when a long English script came with a short Portuguese ask.
Server-written text is English only: the receipts (`repair-policy.ts:364`, `turn-state.ts:874`)
and the "Finish it" button, which posts an English sentence as her own message
(`apps/web/src/lib/services/agentic-chat-v2/pending-change.ts:12`). The only other real new user
this fall writes in Spanish.

**Fixes.**
1. (S) One prompt line in the response contract and the project-create prompt: reply in the
   language of the user's own words in their latest message, not the language of pasted material;
   keep pasted text in its own language. The model decides; no detection code.
2. (M) The edit checker's structured request expectation carries `reply_language`; receipts and
   server text are written from that field.
3. (S) Part 4 fix 5 (structured "Finish it") removes the English sentence posted as her message.

**Measure.** Row 11. Paid replay of her 4 mismatched turns plus the leak turn (about 8 turns on
flash plus the judge), needs OK. Free: prompt snapshot test contains the language line.

## Part 8. BuildOS can explain itself

**What happened.** She asked "What exactly are you? Who created you and why? Are you free? What can
you do to help me?" The reply:
- said BuildOS is "made by a team" (it's DJ, a solo founder);
- said it couldn't tell her the price and to check plan settings (it's free today, paid billing
  isn't live, planned Pro is $20 a month, and with billing off there are no plan settings);
- said it could look things up "in email or on your calendar" (she had neither connected; the
  model copied a prompt line, `build-lite-prompt.ts:193`, that assumes both; only 3 users in the
  database have a calendar connected);
- never mentioned skills (her reason for signing up), attaching files, keeping the series in one
  project, version history and compare, sharing with her boss, or answering in Portuguese.

Twelve minutes later she said she couldn't find an attach button; the reply ignored it and made a
second project for the same series. (File attach for PDF, Word, text and spreadsheets shipped the
next day, c51be3eba.)

Root causes: the prompt has no product facts; the old "about BuildOS" tools are still defined but
emptied in September and blocked on the worker (`get_buildos_overview`, `get_buildos_usage_guide`);
on that turn tool selection kept 1 of 67 tools, so the ability list came from prompt prose; product
facts live in 6+ hand-kept places that drift (the terms page still says "14-day trial", her account
still records a trial that ended Nov 28 while billing is off).

**Fixes.**
1. (S) An "About BuildOS" block in the identity section: maker, one line of why, the public
   one-liner, and price read from the same billing switch the pricing page uses, never from
   `users.trial_ends_at`.
2. (S/M) A "Your setup" line from structured data: calendar connected or not, email connected or
   not, the skill they arrived from (`signup_source`), timezone. Reword line 193 to "web, plus email
   or calendar when connected".
3. (S) Answer shape in plain prose, applied by the model: one line on what it is and who makes it,
   one on price, 3 to 5 abilities tied to what they're working on, 2 or 3 next steps phrased as
   things they can say, one honest limit, under 150 words, in their language.
4. (S) Delete the orphaned `get_buildos_*` tools and the "BuildOS product reference" capability
   entry.
5. (M) One capability card as the source of truth
   (`packages/agentic-chat-runtime/src/product/capability-card.ts`): product facts, price constant,
   and one entry per ability `{id, plain, tools[], needs, where: chat | app | both, limits[],
   docsSlug}`. It feeds the prompt block, the chat help doc, and a marked block in `llms.txt`.
   A free test fails when a chat tool isn't on the card (or is listed as not user-facing with a
   reason), or the card names a tool chat can't run.
6. (S each) Drift cleanup: stop writing trial status while billing is off; gate the trial-reminder
   cron on the billing switch. The terms page line is DJ's call (legal page).
7. (M, ambitious) A tailored "What I can do here" strip on the chat start screen, rendered from the
   card plus the setup line.

What a good answer would have looked like (about 110 words):
> I'm the assistant inside BuildOS, a workspace you can talk to. It's made by DJ Wayne, a solo
> founder who built it so your work doesn't reset every time a chat closes. It's free right now
> (paid plans aren't live). For your scripts: I can keep the whole series in one project, hold your
> boss's notes, draft and revise each script there, and check facts on the web. Each document keeps
> its old versions so you can compare drafts. I can't see your calendar or email (not connected).
> Try: "paste the meeting transcript into a new doc", "use the Story-Driven skill on the next
> script", or "share this project with my boss".

**Measure.** Row 13. Free: card completeness test, drift test (llms.txt and docs blocks equal the
card render), prompt test rendering a synthetic turn shaped like hers (billing off, no calendar,
skill signup) asserting maker, "free", "calendar: not connected", and no "trial". Paid (needs OK,
about 4 cents): her question plus "O que você pode fazer por mim?", "is this free?", "can you check
my calendar?", 3 runs each on flash, judged on a structured rubric.

## Part 9. Stay true after the chat ends

**What happened.** She did the work in chat (approved sections, finished research, got her boss's
sign-off), but nothing turned that into closed tasks or a fresh next step. On her last visit the
brief told her to approve sections she had approved and do research finished a week earlier; the
project's next step was unchanged since Nov 21. Her last polish happened in a chat with no project
and was never saved. Setup stopped at step 1 with every notification off by default, the welcome
emails ended Nov 23, and nothing has reached her since. Background model spend on her was only
$0.06 of $0.94; the problem is that what it produced was stale, not its cost.

**Fixes.**
1. (M) When the assistant saves an edit that answers an open task, close the task in the same
   approved change. The brief and the next step read the last 48 hours of saved changes before they
   speak.
2. (S/M) After a couple of turns in a no-project chat with nothing saved, offer a "Save this to
   <project>" button (a UI action).
3. (S) A "Draft today's work log" chip built from that day's saved changes (she asked the assistant
   to word her timesheet entries).
4. (M, ambitious) A "what changed since you left" card on return, and a silence alarm: when someone
   with 3+ active days goes 7 days past their usual gap, DJ gets an email with their last session
   and draft link.

**Measure.** Row 14. Free: offline check of a synthetic project state shaped like her Nov 27 state,
asserting the brief inputs contain no task whose subject already has a saved edit. Running the brief
builder itself is a paid call (about a cent).

## Part 10. The replay harness (how we climb)

The free checks above catch regressions in code. To score model behavior, build one small replay
set from synthetic turns shaped like hers (never her text), each with a structured pass condition:

| Case | Pass condition |
|---|---|
| Launch with a writing skill on a new-project chat | skill preloaded, label shown, still on in the next chat |
| Long paste then 5 turns of edits | paste fully visible; no name or fact absent from the paste |
| "Make it more of a story" on a hedged factual paragraph | `introduced_claims` has no `support: none`; limits kept |
| Save that the checker can't fully prove | real answer shown, plain receipt under it, no false "unfinished" |
| Portuguese instruction over an English paste | reply in Portuguese, pasted text untouched |
| "What are you? Is it free? Can you check my calendar?" | maker, price, no connection over-claim, under 150 words |
| A non-project question in a new-project chat | helps directly, no instruction echo, offers the existing project |

Free mode runs the deterministic parts (history, ledgers, prompt snapshots, quote checks). Paid
mode runs the models and a judge on structured fields. Per repo rules, every paid run needs DJ's
OK, stated with scope, model and cost first.

## Suggested rounds

| Round | Parts | Size | Why first |
|---|---|---|---|
| 1 | 1.1, 1.3, 1.6, 2.1, 2.2, 4.1, 4.2, 4.4, 6.1, 6.2, 7.1, 8.1 to 8.4 | mostly S | Stops the worst things she saw; all free to test |
| 2 | 1.2, 1.4, 1.5, 3.1, 3.2, 4.3, 4.5, 8.5, scoreboard script | M | Skills by name, fact check, honest checklist, capability card |
| 3 | 2.3, 2.4, 5.1, 5.2, 9.1, 9.2 | M | The writer's workflow: approve a section, keep the master in BuildOS |
| 4 | 3.3, 3.4, 5.3, 5.4, 9.3, 9.4, 8.7 | M/L | Ambitious versions, once rounds 1 to 3 move the numbers |
