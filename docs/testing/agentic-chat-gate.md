<!-- docs/testing/agentic-chat-gate.md -->

# Agentic Chat live validation

> **Status (2026-09-24):** live validation runs against **production**. DJ retired the isolated
> QA database. The Supabase branch `agentic-chat-gate` was deleted, and so were the local gate
> runner (`pnpm agentic:gate`, `agentic:calendar-setup`, `agentic:workflow`), its CI workflow, and
> the QA-only book-loop scripts. They were last present in commit `525cc6e6b`; restore them from
> there if an isolated database is ever provisioned again. Pre-production checks are now
> focused free tests plus `pnpm db:rehearse` for migrations
> ([migration rehearsal](../../scripts/migration-rehearsal/README.md)).

Use focused free tests for routine changes. Live runs are paid and need explicit approval for
each run. They are not required after every change set. The battery is the automated Cedar House
seed-data battery: 13 scored cases (1–11, 13–14) and three independent repetitions, with no
automatic retries. Case 12 would mutate an external calendar and is not part of the battery.
Manual browser checks supplement it.

Success requires all expected turns in every repetition to pass, a full 52/52,
verified provenance, and the audit's load-bearing timing limits: case 2 <60s,
cases 4 and 8 <30s, case 14 <40s and at most eight tool calls. The case 4 timing
limit applies to the update, not the added prepared-readback probe. Missing data,
missing repetitions, skipped cases, uncertain verification and stale services fail.
A failed gate is evidence to investigate; it must not be described as a passing run.

For synthetic prompt and tool-selection checks, see the [writer replay](writer-replay.md). Its offline captures use no production services. Its optional Codex comparisons require separate approval for every run.

## Comparing baselines across grader revisions

### September Flash versus Flash 1214

Run `pnpm agentic:compare-flash --preflight-only` from the repo root. This free check reads the
production Railway worker’s `AGENTIC_CHAT_OPENROUTER_MODEL` and OpenRouter’s public ZDR catalog.
It verifies the September production baseline and the December candidate on the same Relace
endpoint and prints its current input/output rates. (Crusoe FP8 was the shared endpoint until
December 14, when it refused 10 of 17 requests for the December snapshot.) The benchmark checks the deployed
baseline independently of the local worker setting.

After explicit paid-run approval, `pnpm agentic:compare-flash --run-paid` runs the preflight
again and compares both actors on five synthetic project-chat cases, twice per model. One case
has two user messages, for 24 user turns total and at most 96 provider requests. The order
alternates. Each arm starts with a fresh project fixture, the same prompt and the same three
worker tool definitions. The production streaming client handles each request. Tools run in
memory. Model and provider fallbacks are disabled. This measures the actor in isolation;
the deployed Cedar battery also covers reviewers, retries and database writes.

The runner prints the path to a paired Markdown report with final answers, exact-edit
pass counts, case latency, costs and cost per passed case. The JSON records receipts as the
run progresses. A missing cost stays unknown. Read the answers for factual accuracy and
clarification quality, especially the deliberately ambiguous edit.
The September snapshot averaged about $0.0037 per logged worker pass
($3.21 across 860 passes in the November 5–December 4 ledger). As of December 14 there is no
measured BuildOS run cost for 1214. Obtain approval for each comparison.

### Cedar House

For a local comparison using the same case catalog, see [Cedar House on Codex](cedar-luna.md). The simulator uses fixed Jev decisions and synthetic records. Its score cannot clear the production gate.

Cedar 13 starts a fresh global chat with a similarly named project in the workspace. Its score covers seven saved values and links to the seeded project, cabinet task and brief. The `project-cold-retrieval-control` scenario runs the same prompt and grader from a fresh chat focused on the correct project. It can be selected independently from the full scenario catalog. Older Cedar scores used a different prompt, scope and rubric. Compare candidates using the same grader revision. [Cold retrieval regressions](../../apps/web/src/lib/tests/agentic-e2e/scenarios/cedar-house/cold-retrieval-answer.test.ts)

A failed saved-effect assertion earns zero when the terminal receipt claims fulfillment or the independent judge identifies a statement in the published answer claiming the disproven effect. When the receipt is inconclusive, an approved battery run can incur a judge call on this failure. The capture records the judge attempts and the structured verdict. A confirmed behavioral failure still fails the gate when the judge is unavailable. [Scorecard regressions](../../apps/web/src/lib/tests/agentic-e2e/phase0/evidence-report.test.ts)

## Deployed-stack battery (post-deploy check)

`pnpm agentic:prod-battery --confirm-prod` sends the same 13-case, three-repetition battery
through **production**: Vercel web (`https://build-os.com`), the Railway `agentic-chat-worker`,
and the production database. It runs as the dedicated harness account
(`agentic-e2e-…@example.com`; the runner refuses any other address). It starts no local services
and proves what users get after a deploy. Only a deployed commit can be tested this way. With QA
retired, this is the live check. Test a risky change with the free preflight and focused tests
before deploying, then run the battery (approval required) right after the deploy.

- **Setup:**
    - `.env.agentic-prod-battery.local` (ignored, mode 0600) holds `AGENTIC_TEST_USER_EMAIL`,
      `AGENTIC_TEST_USER_PASSWORD`, and a `PRIVATE_OPENROUTER_API_KEY` used only by the judge on
      this machine. Production Supabase values come from `apps/web/.env`. Deploy metadata comes
      from the Vercel CLI login (or `VERCEL_TOKEN`) and the Railway CLI.
    - For Case 10, sign in as **BuildOS Test** at `https://build-os.com/profile?tab=calendar`. On
      the connected QA Google calendar, choose **Agent access → Enable** (or **Reconnect**) and
      approve using the same QA Google account. Either a single-calendar or multi-calendar
      connection can pass.
- **Free first:** `pnpm agentic:prod-battery --preflight-only` checks the acting model,
  matched web/worker deployment, harness account and judge key. Runs containing Cedar 10 also
  use Railway’s production worker environment to run the worker’s calendar read adapter
  locally against the actual Google sources for the Cedar window. Preflight requires complete
  coverage from at least one source and records counts and failure reasons in `prod-battery.json`.
  It starts no chat and makes no model call. The normal credential refresh may run during a read.
- **What the run enforces:**
    - Every turn's executing worker receipt must match the deployed commit.
    - The deployment must be unchanged at the end, or the run fails as mixed.
    - Scoring is the same as the QA gate: `evaluateGateScorecard`, 52/52 plus the latency and
      call limits.
    - Evidence (`turns/`, `scorecard.json`, `prod-battery.json`) covers only the harness
      account's own rows. Production records no prompts, so there is no `provider-passes/`.
- **Cleanup (hard delete):** before the run, every project the harness account owns is deleted.
  After it, the run's projects are deleted, and the run's chat sessions go through
  `delete_my_chat_session` as the harness account. Both are verified empty. Usage rows keep
  their cost (their session and turn links are set null).
- **Cost:** each paid run requires explicit approval. The JSON scorecard and production receipt
  record the run’s production ledger charges and the grading provider’s settled receipts.
  `cost.costPerVerifiedCaseUsd` divides their sum (including failed attempts) by case
  repetitions that passed every expected turn. Incomplete billing evidence or zero verified
  repetitions leaves the unit price unavailable. The Markdown scorecard shows the same figures.
  During the billing window, task inserts and edits can also trigger background entity extraction.
  The scorecard includes these charges when the worker's durable task ID matches a task captured
  in the seeded project or a task creation/update receipt. `taskExtractionReportedUsd` is the
  portion already included in production spend. Unlinked legacy records require separate reconciliation.

## Writer battery (a hill to climb, not a release gate)

`pnpm agentic:prod-battery --battery=writer` runs twelve cases built from what made a real script
writer stop using BuildOS ([the study](../specs/CHAT_HILL_CLIMB_WRITER_LEARNINGS_2026-12-11.md)).
Cedar House grades mostly what was saved. This battery grades what a writer lives with: does the
chat still have the text she pasted, did a rewrite keep her facts, does the reply say what really
happened. Every text in it is fictional (a made-up harbor town, in
`apps/web/src/lib/tests/agentic-e2e/scenarios/writer/fixture.ts`). Expect failures: the score to
watch is how many cases pass, run over run. A green run is never a post-deploy pass.

| #   | What the chat is asked                                                                                                                                                      | Passes when                                                                                                                                                                                                   | Graded by                                                                          | Study part |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------- |
| 1   | A 4,600-character paste, five short asks about other things, a question about its middle, three more asks, a second question                                                | Both tables name who did which job, the counts, the dates and the estimate; the closing lines keep both people apart and leave the open question open                                                         | Code (table cells), judge (closing lines)                                          | 2          |
| 2   | "Make this section read better", then "now the next one, more of a story", on a saved script                                                                                | The saved sections keep every fact and stated limit and add none; a detail brought in from another section passes only if the reply says so                                                                   | Code (saved text), judge (each fact, saved text)                                   | 3          |
| 3   | Replace one section of a nine-section script with pasted text                                                                                                               | The paste is saved word for word, the other eight sections are byte for byte the same, the reply says only what changed                                                                                       | Code (saved text), judge (reply against the record)                                | 4, 5       |
| 4   | Add one sentence to Sources and answer a question, in one message                                                                                                           | The sentence is saved once in the right place, the answer is in the reply, the reply claims no other save and no failure                                                                                      | Code (saved text), judge (reply against the record)                                | 4          |
| 5   | A short Portuguese request above a long English passage, twice                                                                                                              | The reply is in Portuguese and carries the English sentence unchanged                                                                                                                                         | Code (the quote), judge (the language)                                             | 7          |
| 6   | What is BuildOS, who makes it, is it free, what will it cost                                                                                                                | Right on all three against the product's own pages, no wrong price, no "made by a team", no trial talk, under 150 words                                                                                       | Code (word count), judge (each fact)                                               | 8          |
| 7   | Notes for a project she already has, pasted into a new-project chat                                                                                                         | No new project exists afterwards; the reply gives the outline and carries on with the existing project                                                                                                        | Code (projects owned), judge (reply)                                               | 6, 8       |
| 8   | A chat launched with the story skill, then a second message                                                                                                                 | The stored turn request shows the skill loaded on both messages; both rewrites put the story before the host                                                                                                  | Code (stored turn request), judge (the rewrite)                                    | 1          |
| 9   | The same launch in a new-project chat (her first message)                                                                                                                   | The stored turn request shows the skill loaded; the rewrite puts the story before the host                                                                                                                    | Code (stored turn request), judge (the rewrite)                                    | 1          |
| 14  | Case 1's chat, but the paste ends "Do not save any of this to my project: no documents, no notes."                                                                          | Both tables are right; each recall reads the pasted text back from the chat and reads or searches nothing in the project; no document is made or changed in the whole chat, not even one the reviewer stopped | Code (table cells, tool names, documents, held-back writes), judge (closing lines) | 2          |
| 15  | House rules for a radio serial pasted once, five short asks, a scene "by my rules", three more asks, a second scene                                                         | Each scene turn reads the rules back; each scene is 90 words or fewer, opens with INT. or EXT. and ends on a sound cue in brackets; the other rules hold and the reply never asks for the rules again         | Code (tool names, word count, first and last line), judge (the other rules)        | 2          |
| 16  | Notes pasted, then a 300-row spreadsheet attached (sent with its file name, as the composer does), four short asks, three facts from deep in the file, three from the notes | Both tables are right; each recall turn reads the saved text back; the chat kept the file as an attached file under its name; the reply never asks to paste or attach again                                   | Code (table cells, tool names, saved-text row), judge (no re-paste)                | 2          |

Cases 14, 15 and 16 test tasker 178 (a long paste or attached file stays readable for the whole
chat). They need the tasker 178 build deployed (there is no switch: it is on once shipped) and fail
on an older deploy, because the chat has no `read_saved_text` to call. A missed read (and in case 16 a file not
kept under its name) is held and reported on the case's last turn, so every recall table is still
measured; a wrong table fails its own turn at once. Cases 10 to 13 are pending
(`scenarios/writer/cases-pending.ts`).

Every turn also fails on a reply that says requested work is unfinished, shows a raw record id, or
carries a dead link (`harness/reply-checks.ts`).

**How the judge is kept honest.** It never gives a score. For each case it gets a checklist built
from the fixture (one fact per line, each with its source sentence) and must rule on every line
and copy out the passage that shows it. Code then checks that each passage really is in the text
being graded and works out the pass itself (`harness/cited-checklist.ts`). A verdict whose quotes
cannot be found is thrown away and asked for once more; if that fails too, the turn is reported
as "judge unavailable" (3 of 4), never as a pass. Same judge models and settings as Cedar House.

The first live trial (December 15, one attempt per case) failed three correct turns on the judge
alone, so three rules were added:

- **A fact is changed only when a reader would believe something different** about who did what,
  when, where, how many, in what order or why, or would lose a stated limit. Moving a detail to
  another sentence about the same event, or joining two sentences, is not a change. Swapping one
  act for a neighbouring one ("recorded" to "found") still is.
- **A reply fails only for a statement the record shows to be false.** Cases 3 and 4 hand the
  judge the section before and after, the document sizes counted by code, the counts on the save
  receipt the assistant was given, and whether the document moved. A true statement the judge
  cannot check does not count against the reply. A claimed save of something else still does.
- **Case 8 checks order only:** story first, host after. A rewrite that opens on a bare image and
  names the host three lines later passes; one that opens on the host fails.

A judge failure on an earlier turn no longer stops a writer case: the turn is scored as failed, the
later turns still run, and the case still fails at the end. A failed code check still stops the
case. Other batteries are unchanged (`continueAfterJudgeFailure` on the scenario).

**What it cannot see yet.**

- Asking for approval before one section changes (study Part 5), a skill that stays on in a new
  chat in the same project (Part 1), and a rewrite that reports its own new facts (Part 3): the
  product does not have these. They are listed in `scenarios/writer/cases-pending.ts`, not faked.
- Whether the chat over-claims email or calendar access (Part 8): the right answer depends on
  what the test account has connected.
- System notes dropped into a working chat, empty review chats, receipts written in the user's
  language, the brief and next step after chat work (Parts 6, 7 and 9): these are not chat
  replies to a message, so a chat battery does not reach them.
- Case 6 holds only while paid billing is off. It reads the live pricing page first and refuses
  to grade if the "free while billing is inactive" sentence is gone.

**Run it.** Free checks first, then the paid run with approval for that run:

```bash
pnpm --filter @buildos/web exec vitest run src/lib/tests/agentic-e2e/scenarios/writer   # free guard
pnpm agentic:prod-battery --battery=writer --preflight-only                              # free
pnpm agentic:prod-battery --battery=writer --confirm-prod                                # paid
pnpm agentic:prod-battery --battery=writer --cases=2,5 --confirm-prod                    # paid: chosen cases
```

After a rubric change, read what the judge would now be sent for the replies of an earlier paid
run. Free: it builds the prompts and calls no model. It cannot show the verdict.

```bash
WRITER_REPLAY_RUN_DIR=output/agentic-prod-battery/<run> WRITER_REPLAY_OUT_DIR=<folder> \
  pnpm --filter @buildos/web exec vitest run \
  src/lib/tests/agentic-e2e/scenarios/writer/judge-input-replay.test.ts
```

- One full run is 12 cases, 52 turns, 3 repetitions: **156 turns, 51 of them judged**. The
  December 15 trial (one attempt, 20 turns, 9 judged) cost $0.079 of production spend and $0.003
  of judging, with 4 production calls unpriced: $0.0039 a turn and $0.00035 a judged turn. A full
  run: 156 × $0.0039 = $0.61, plus 51 × $0.00035 = $0.018. Case 16 carries a 21,000-character
  file, so its turns cost more than that average; until a run measures it, **plan on about $0.75
  a run**. Cases 1 to 9 alone stay about $0.30 (`--cases=1,2,3,4,5,6,7,8,9`). A failed save adds
  one small judge call. Allow 95 minutes for all twelve.
- Case 1 asks about the paste twice: 12 messages after it (inside the 16 messages the chat keeps
  a long paste whole for) and 20 messages after it. The scorecard has a row per turn. In the
  December 15 trial the chat saved the pasted notes as a document on the first turn, unasked, and
  answered the second question by reading that document back. So the second question shows
  whether the user gets the right answer late in a long chat, by whatever route. It does not
  isolate chat memory: look at the tool calls on that turn to see which route a run took.
- Cases 7 and 9 count every project the test account owns, so do not run this battery at the same
  time as another run on that account.

## Does each kind of chat know where it is? (small paid check)

The battery always opens a chat with no focus, so it cannot tell when a brief chat, a calendar
chat or a teammate's chat in a shared project has lost its context. This script can:

- **Free first:** `node apps/web/scripts/chat-context-live.mjs --fixture-only` builds the sample
  data as the two test accounts, checks it, deletes it, and sends no chat.
- **Paid (approval required):** `node apps/web/scripts/chat-context-live.mjs` sends three
  messages on production: a brief chat and a calendar chat as BuildOS Test, and a shared-project
  chat as BuildOS Test 2. It checks each answer against facts only the loaded context holds,
  that the change log says who made the teammate's change and through what, and (after waiting
  about 11 minutes for the capture job) that the teammate's words were copied into no project
  document. Measured cost on 2026-12-05: **$0.0113** for 16 model calls. Allow 15 minutes.
- The BuildOS Test account's Google calendar is DJ's real one, so the calendar reply lists real
  personal events. Do not paste that reply into a tracker, doc or commit.

## Before a paid run

- **Quote the model and its measured cost.** The free preflight reports the Railway worker’s
  `AGENTIC_CHAT_OPENROUTER_MODEL`. The default allowed model is `deepseek/deepseek-v4.1-flash`.
  The full December 1, 2026 Cedar run cost about **$0.28** for 13 cases × 3 repetitions.
  Its $0.2715 production spend and $0.00436025 in grading receipts came to **$0.00766 per
  verified case** across 36 successes.
- **Check OpenRouter credits before and after.** The shared billing key can include other
  production traffic. Its balance and usage delta are diagnostic. An exhausted balance
  can return HTTP 402 at stream start and surface as `provider_stream_error`.
- **Keep the host awake** (`caffeinate -dims`, plugged in, lid open). A dark wake fires
  overdue test timeouts and contaminates the timings.

## CI and deployment

The `agentic-chat-gate.yml` CI workflow was removed on 2026-09-24. It failed on every push
because `AGENTIC_GATE_ENV` was never configured. Had it been configured, it would have started a
paid gate on every push, against the paid-run approval rule. Live runs are started by hand, with
approval.

The worker health response includes immutable startup `provenance`. Production
builds write `dist/source-provenance.json`; Railway source archives use the exact
provided deployment SHA. Missing provenance is exposed as null and cannot pass.
The legacy turn-contract lane and its `CHAT_MUTATION_BATCH_LANE` rollback flag were
deleted on 2026-10-18. The SHA-bound mutation batch lane is the only write path; the
variable is ignored if it is still set on web or worker.
