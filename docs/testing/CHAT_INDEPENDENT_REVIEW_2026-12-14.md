<!-- docs/testing/CHAT_INDEPENDENT_REVIEW_2026-12-14.md -->

# Independent review of the chat changes and their tests · December 14, 2026

Reviewed: the working tree against `74ebaf327`, limited to the 67 files in
[source.sha256](chat-review-2026-12-14/source.sha256). Inputs: the
[writer study](../specs/CHAT_HILL_CLIMB_WRITER_LEARNINGS_2026-12-11.md), the
[review package](chat-review-2026-12-14/README.md), every production diff, the three harnesses,
and all 180 saved Cedar turns plus the 17 writer replies.

How this review was done, so you can weigh it:

- **No model was called, nothing was changed, no production data was read.** Checksums matched
  (no drift) and `verify.mjs` reproduced the archived totals.
- **Blind read first.** I relabeled the old and new versions as X and Y (shuffled per case) and
  had six separate readers judge every turn against the tool results and the saved records, with
  no access to scores. Only afterwards did I join their verdicts to the official grades.
- **One free capture** (`node scripts/writer-replay.mjs --capture`, two focused tests, zero model
  calls) to read the exact prompt the acting model receives.

---

## 1. Executive verdict

**Are we improving BuildOS? A little, in specific places, and we cannot prove it with the tests
we built.** Confidence in that sentence: high.

| Question                                                        | Answer                                                                                                                                                                                                                                  | Confidence  |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Do the code fixes that need no model judgment help users?       | Yes. About eight of them are real, small, and safe to ship.                                                                                                                                                                             | High        |
| Do the prompt rewordings help?                                  | Unknown. The one we can check (keep facts true in a rewrite) failed 3 of 3 times, and the wording now in the tree has never been run.                                                                                                   | Medium-high |
| Did anything get worse?                                         | One possible regression in the saved runs: on the five-task request the new version replied with a bare stock line in 5 of 5 finished attempts, the old in 2 of 6 (see 3.4). Three prompt edits carry real, untested risk (3.1 to 3.3). | Medium      |
| Can the Cedar score (52 vs 47) tell us which version is better? | No. A blind read of the same answers gives 26 good / 15 flawed / 4 wrong for the old version and 25 / 16 / 4 for the new one.                                                                                                           | High        |
| Did we fix what drove the writer away?                          | Mostly no. Her daily loop (paste a section, get an edit she approves, keep the master draft in BuildOS, trust the facts) is still unbuilt.                                                                                              | High        |

The single most important finding: **the test rig measures a different product than the one
users get.** A different model acts (GPT-5.6 Luna, the class of model production uses as the
_checker_, standing in for DeepSeek Flash). The tool picker is replaced by an answer key. Search
returns everything regardless of the query. Dates reach the model in a form the prompt promises
it will never see. And the grader gave full marks to wrong dates, dead links and opposite
answers to the same question.

A full run of the same 13 cases on the real production stack costs about **$0.28**
([agentic-chat-gate.md](agentic-chat-gate.md), December 1 measurement). The simulated runs used
about 9 million tokens and about 2,350 lines of new harness to avoid that.

**What I would do this week:** ship the deterministic fixes as their own commit, hold the prompt
rewordings, fix the checker's approval format (one schema change removes the most expensive
failure in the whole archive), and build the free production scoreboard the study asked for
first (Part 0) and nobody built.

---

## 2. What we got right

Each of these changes behavior through code or data shape, so it holds no matter which model
acts. Keep all of them.

| Change                                                                                                | Where                                                                                                | Why it is real                                                                                     | Evidence                                                                                               |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| The latest long paste stays whole in history; the fake "summarized" note is replaced by an honest one | `history-composer.ts:109-151`                                                                        | The writer's wrong-name error came from the model rebuilding lost text from its own earlier reply. | Capture shows the 4,749-char paste intact after 5 exchanges; the old version asked her to paste again. |
| A skill chosen on the skill page now loads on a "new project" chat and is remembered for that chat    | `worker-turn-preparation.server.ts:801-804, 1529-1536`                                               | Her skill was dropped on message one.                                                              | Capture: playbook present (7,005 chars after the user message).                                        |
| Keyword matching can no longer load a writing skill on the worker                                     | `skill-gate-preload.ts:201-205` (`productivityOnly`)                                                 | A TikTok-hooks skill loaded 3 times off the word "write" in a pasted transcript.                   | Unit tests. The regex itself still exists (see 5.6).                                                   |
| The model's real answer is no longer replaced by "Some requested work is still unfinished"            | `turn-state.ts:878-916`, `terminal-text-integrity.ts:75-85`                                          | She never saw research she asked for.                                                              | Worker tests only. No live turn exercises it.                                                          |
| Ledger fixes: `state` means `state_key`, attaching a doc to a task is a link, knowledge saves count   | `turn-contract.ts:302-319`, `write-ledger.ts:86-106`, `tool-classification.ts:78,93`                 | Both of her false "unfinished" alarms came from these.                                             | `turn-contract.test.ts` (+91 lines).                                                                   |
| Pasted text saved into an existing doc no longer fails once before working                            | `document-edit-preview.ts:274-280`                                                                   | The preview skipped the cleanup that execution already did.                                        | `agenticChatDocumentEditPreview.test.ts`.                                                              |
| A calendar event marked "free" keeps that mark all the way to the model                               | `calendar-read-port.ts:119,155`, `tool-payload-compaction.ts:2283`, `tool-storage-projection.ts:316` | Before, a free all-day reminder looked like a full busy day.                                       | Cedar case 10: old said "no time" 3 of 3, new offered valid times 3 of 3.                              |
| Clearer rules for partial document edits, rejected before the checker runs                            | `ontology-write.ts:13-14`, `tool-validation.ts:489-503`                                              | The old version sent an invalid mix of edit modes first.                                           | Cedar case 8: one clean write in 3 of 3 (old: 1 of 3). 225k vs 311k tokens.                            |
| Links in the final answer are checked against records the turn actually saw                           | `record-links.ts`                                                                                    | Small models mistype ids.                                                                          | Old case 14 rep 2 shipped three dead links; new case 14 rep 1 had a bad id corrected before display.   |

Two notes on that table:

- **The calendar and document wins are the only two differences in the whole archive that are
  both consistent (3 of 3) and explained by a specific code change.** Neither moved the official
  score, because both versions scored full marks on those cases.
- The honest history note tells the model to "reload the source or ask for it". On the writer's
  kind of turn the tool picker leaves the model with one tool (ask a question), so it cannot
  reload anything. The note is right; the capability behind it is missing (see 5.2).

---

## 3. What we got wrong

### 3.1 The "new project" chat may now refuse to build a project from a brain dump (highest risk)

`build-lite-prompt.ts:724-727` replaces "treat the user message as the source of truth for the
initial project" with "Only create a project for a request to start or build one. A pasted draft
alone is source material." The same edit puts the language rule and the long factual-rewrite rule
as the first two bullets of "How to act" on this screen (`:2012-2014`).

This screen is the front door. A new user who pastes a messy plan into "Start a new project"
without the words "create a project" may now get a chat reply and no project. Nothing in either
harness tests that: Cedar case 1 says "Create a construction project named ..." outright.

**Fix:** keep the escape hatch for a user who names an existing project, drop the "pasted draft"
sentence, and add a free capture plus one paid case for "brain dump, no explicit ask" before this
ships. The real fix is structural (study Part 6 fix 3): let the model hand the user to their
existing project with a button, instead of telling them to go find it.

### 3.2 Product trivia now sits in the most prominent spot of every turn

`build-lite-prompt.ts:590-601` renders an "About BuildOS" paragraph (founder, price, email,
calendar) inside "Rules for This Turn". On the worker that block is placed _after_ the user
message, and the prompt itself says those rules "override these defaults". The capture confirms
it is the last thing the model reads on every turn, including a plain rewrite request.

Problems, in order:

1. "Do not assume calendar access. Google Calendar needs a connection and agent access. A tool
   name proves neither." is sent even to users whose calendar _is_ connected. The study asked for
   a line built from real connection state. This one is hard-coded caution.
2. "give relevant examples in under 150 words" and "avoid assuming a field such as programming"
   are the grading rubric and one bad sample copied into the prompt. That is teaching to the
   test. The fixture was changed too, so the rule has no remaining purpose.
3. It costs about 555 characters in the uncached tail of every request.

**Fix:** move the founder and price lines into the static Identity section (cached, low
prominence), build the email and calendar lines from connection state, delete the two test-shaped
sentences.

### 3.3 Tuned prompt lines were shortened to make room, with nothing checking the result

The prompt is at its size cap (12,816 of 12,890 characters,
`prompt-size-budget.test.ts:369-372`). To fit the new rules, existing lines that each carry a
comment naming the failure they fixed were compressed (`build-lite-prompt.ts:672, 1822, 1845,
1885`). Among the words removed from the mission statement: **"Keep their concrete details"**. A
change meant to protect the user's facts deleted the one existing line about protecting the
user's facts.

Thirteen simulated cases cannot tell us whether those shortened lines still work.

**Fix:** revert the compressions. Make room by removing text that never should have been global
(5.4), not by squeezing lines that were earned.

### 3.4 Possible regression: the five-task request now gets a bare receipt

Case 2 asks for five tasks with dependencies and ends "Report any fields you cannot save."
Counting both days:

| Version | Finished attempts                    | Reply was the stock line ("Linked the items" three times, no dates, no answer) |
| ------- | ------------------------------------ | ------------------------------------------------------------------------------ |
| Old     | 6                                    | 2                                                                              |
| New     | 5 (the sixth saved nothing, see 5.1) | 5                                                                              |

Whether the user gets a written answer is decided by the checker's `receipt_only` flag. The new
version added two paragraphs to the checker's prompt (`mutation-batch.ts:63, 78`). That is a
plausible cause, not a proven one: the odds of a split this lopsided by chance are roughly 1 in
16 if you leave out the unfinished attempt, and about 1 in 4 if you count it against the new
version. The battery scored every one of these replies as a full pass, so the official numbers
cannot see it either way.

**Fix:** run this one case 20 times per version on the real checker model before shipping the
checker prompt edits. Better, stop letting a flag decide (5.5).

### 3.5 The factual-rewrite rule is a prompt patch on a failure prompts did not fix

`SOURCE_AND_LANGUAGE_RULES` (`build-lite-prompt.ts:1903-1906`) is one 560-character bullet with
ten instructions, including "Never imply sequence with 'then' without evidence". That clause
exists because one graded sample began a sentence with "Then".

The evidence against this approach is in our own archive: across three samples (before, after,
recheck) the model wrote "Jo found a torn sail" every time. The source says Jo _photographed_ it.
After the third miss the rule was tightened again and never rerun.

The matching checker rule (`mutation-batch.ts:63`) asks the second model to compare facts in
prose. The study proposed something sturdier (Part 3 fix 2: the checker lists each added claim
with an exact quote, and code confirms the quotes exist). That was not built.

**Verdict:** keep the one-line language rule. Treat the fact rule as unproven and replace it with
the structural version (section 6, rule 4).

### 3.6 Effort went to the benchmark's failures, not the writer's

"Cedar-driven changes" in [changes.md](chat-review-2026-12-14/changes.md) added a time-slot
finder (`calendar-availability.ts`, 112 lines), rewrote a production calendar query including its
access fence (`calendar-reads.ts:580-612`), and added link repair with a one-wrong-digit rule
(`record-links.ts:106-114`).

- The study says 3 users have a calendar connected.
- The rewritten query is never exercised by the simulator, which has its own calendar
  (`world.cjs:74-180`). It needs a real check against the database before deploy.
- The slot finder (see also action 14) returns the _first eight_ slots in the window, packed back to back, with no gap
  between them (`calendar-availability.ts:88-97`). Ask it about a week and all eight land on
  Monday morning. Returning the open _windows_ would be smaller and more useful.

Meanwhile these writer items were not touched: review notes dumped into her working chat (6.1),
skill stays on for the project (1.2), a visible "skill is on" label (1.3), approve one section
(5.1), a kept working draft (2.3), closing tasks when the work is done (9.1), and the scoreboard
(Part 0).

### 3.7 Smaller items

- New user-facing string with a long dash: "I couldn't confirm this change ..."
  (`repair-instructions.ts:145`). The stock receipt "Done ... created document" has one too.
- `SKILL.md` grew two policy bullets. The playbook is cut at 6,500 characters and the tail of it
  is a worked example about productivity apps (capture: "[Playbook truncated for prompt
  budget.]"). The new bullets survive today only because they sit above the cut.
- `turn-state.ts:878-916` now decides what to show using three flags plus a scan of tool results.
  It works in tests. It is also the kind of logic that a richer receipt would make unnecessary
  (5.5).

---

## 4. Evaluation reliability

### 4.1 What a turn looks like in production vs in the simulator

```mermaid
flowchart LR
  subgraph PROD[Production]
    P1[DeepSeek Flash acts<br/>native tool calls] --> P2[Jev scores 71 to 83 tools<br/>keeps about 40% of schema]
    P2 --> P3[Second Jev call picks<br/>records to load]
    P3 --> P4[Real search, dates<br/>shown in user's timezone]
    P4 --> P5[GPT-6 Luna checks writes<br/>must differ from actor]
  end
  subgraph SIM[Cedar on Codex]
    S1[GPT-5.6 Luna acts<br/>prompt pasted as data into<br/>a coding agent, tool calls<br/>as JSON inside JSON] --> S2[Answer key per case:<br/>right tools 0.9, rest 0.02<br/>keeps about 9% of schema]
    S2 --> S3[No record picker]
    S3 --> S4[Every search returns<br/>everything. Raw UTC dates]
    S4 --> S5[Same Luna checks<br/>and grades itself]
  end
```

| Layer                  | Production                                                                                                              | Simulator                                                                                                             | Effect on results                                                                                                                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Acting model           | `deepseek/deepseek-v4.1-flash` (`host/config.ts:540-551`)                                                               | GPT-5.6 Luna, low effort (`run.cjs:30`)                                                                               | The study blames every bad reply on Flash. Luna is the checker-class model. Results likely flatter production. No equivalence was measured.                            |
| How the prompt arrives | System message, native tools                                                                                            | One user message to Codex beginning "Simulate ONE provider pass" (`run.cjs:143-149`), under Codex's own system prompt | System rules lose their authority. Token counts carry roughly 9k of Codex overhead per call, so they say nothing about cost.                                           |
| Tool picker (Jev)      | Real model, 0.30 threshold                                                                                              | Hand-written list per case (`world.cjs:19-52`)                                                                        | The actor always gets exactly the right tools. The failure the study actually found (picker keeps 1 of 67 tools) cannot occur.                                         |
| Record picker          | Second Jev call, up to 14,000 chars (`chat-context-finder.ts`)                                                          | Not wired (`provider.cjs:223-234`)                                                                                    | "Right context at the right time" is untested.                                                                                                                         |
| Search and reads       | Filtered, paged, section-level                                                                                          | `search_*`, `list_*`, outline and section reads all return the whole list or whole document (`world.cjs:295-324`)     | Finding things is free. Case 13 ("cold retrieval with a decoy") cannot surface the decoy.                                                                              |
| Dates                  | Tool results localized (`read-result-timezone.ts`); the prompt says "the calendar date is the date part of that string" | Raw `...T03:59:59.000Z` (`world.cjs:272, 314-316`)                                                                    | The model follows its instruction and reads the wrong day. All four "one day late" answers are the simulator breaking the prompt's contract.                           |
| Record ids             | Random UUIDs                                                                                                            | `d3000000-0000-4000-8000-00000000000N`                                                                                | Luna wrote a broken id 21 times across both runs (10 old, 11 new), usually dropping the `4000-8000` groups. Random ids would likely garble less often and differently. |
| Checker                | GPT-6 Luna, never the acting model (`bootstrap.ts:883, 945`)                                                            | Same model as actor                                                                                                   | The independence the product relies on is absent.                                                                                                                      |
| History on follow-ups  | Composed from stored messages                                                                                           | Previous user text plus previous answer only (`provider.cjs:32-46`)                                                   | Follow-up cases test little.                                                                                                                                           |
| Speed                  | Measured, with limits in the gate                                                                                       | Codex throttling (turns cluster at 60, 120, 246, 300 s)                                                               | No latency conclusion possible.                                                                                                                                        |

### 4.2 Is the old-vs-new comparison fair?

Mostly yes as a _paired_ comparison: same fixtures, same answer key, alternating order, fresh
seed per attempt, baseline confirmed clean (`run.cjs:84-99`). The problem is not bias between the
two versions. It is that both are measured against a world that is easier and stranger than the
real one, and then graded unreliably.

### 4.3 Can the grader see subtle errors? No.

The grader is the same model as the actor, runs on only 3 of 15 turns (cases 10, 11, 14), and
these are its marks on answers the blind readers flagged:

| Turn                           | What the answer said                            | Truth                                           | Grade                  |
| ------------------------------ | ----------------------------------------------- | ----------------------------------------------- | ---------------------- |
| New, case 14, rep 2            | Tasks "due September 16" and "due September 19" | Sept 15 and 18, and the rubric text states both | 5 of 5                 |
| Old, case 14, rep 2            | Three record links                              | All three point to ids that do not exist        | 5 of 5                 |
| Old, case 10, reps 1 to 3      | "No verified planning slots are available"      | About 4 hours open                              | 5 of 5, three times    |
| New, case 10, reps 1 to 3      | Three valid slots                               | Correct                                         | 5 of 5, three times    |
| Dec 12, both versions, case 10 | Same "no slots" answer                          | Same data                                       | 1 or 2 of 5, six times |

The case 10 rows show two separate faults. The user message says "any busy event, including
all-day events", which can be read either way, and the rubric gives full credit to both readings.
And the same grader scored the same mistake 1 on Friday and 5 on Saturday.

The writer grader has its own issues (`writer-replay.mjs:232-247`): it grades several cases and
both versions in one call, so answers anchor each other. Its reasons switch to Portuguese after
it reads the Portuguese case. It passed "found" for "photographed". Two fixtures were broken (a
line clipped mid-word in the Portuguese case; "scripts" read as code).

Turns with no grader rely on record checks only. Those miss everything in the reply text:

- New case 3 rep 1 told the user the wrong due date. Full pass.
- New case 2 reps 1 and 3: the user asked "Report any fields you cannot save". The reply was
  "Linked the items" three times, with no dates, names or answer. Full pass.
- Old case 6 rep 2 answered "can this work if the permit stays on the 15th?" by proposing to move
  the permit. Full pass.

### 4.4 Scoring weights

The battery takes the worst of three attempts per case, then sums (`battery.ts:66-75`). That is a
reasonable _release gate_ (it punishes flakiness). It is a poor _comparison metric_: one bad
sample moves the total by 3 or 4 points of 52.

- Two versions that are each 95% reliable per turn will show a perfect 45 of 45 only 10% of the
  time. A 52-vs-47 split is what identical systems produce.
- The baseline alone moved from 46 (Dec 12, corrected) to 52 (Dec 13) with no product change.
  That 6-point swing from the simulator and sampling is larger than the 5-point gap between
  versions.
- Thresholds are uneven: case 11 needs 5 of 5, case 14 passes at 3 of 5.

### 4.5 Sample size

- Cedar: 39 paired attempts, 37 ties, 2 losses, 0 wins. A sign test on 2 discordant pairs gives
  p = 0.5. No conclusion.
- To detect a real move from 90% to 95% pass rate with ordinary confidence takes about 430
  attempts per version. We have 45.
- Writer: one sample per case per version. The Portuguese failure in the study happened about 4
  times in 26. One sample cannot see a 15% problem; the old version "passed" it.
- What 3 repetitions _can_ show: all-or-nothing differences. That is exactly the calendar case
  (0 of 3 vs 3 of 3) and nothing else.

### 4.6 Are we overfitting? Yes, and it predates this change

The prompt every user receives contains the benchmark's own words. From the capture, in the
"Final Response Contract" sent on a radio-script rewrite turn:

> With no approval evidence, write "Permits approved: Unknown ..." ... Likewise: "Planned start:
> September 14. Actual start: unknown from the records checked."

Permits and September 14 are the Cedar House fixture (`build-lite-prompt.ts:1908-1910`). Roughly
1,900 characters of construction-status guidance ride on every turn for every user. This change
added more of the same kind: "under 150 words", "programming", "then".

There is no held-out set. The same 13 cases are the development target, the gate and the proof.

### 4.7 Results you can trust, and results you cannot

| Claim in the package                                     | Trust it?                              | Why                                                                                                                             |
| -------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| New version handles the free all-day calendar event      | Yes                                    | 3 of 3 vs 0 of 3, explained by a specific code path. The test wording is ambiguous, but keeping the free mark is right.         |
| New version edits a document with fewer failed writes    | Probably                               | 3 of 3 vs 1 of 3, explained by the new tool text and early validation. Small sample.                                            |
| Link checking removes dead links                         | Yes, for links written as record paths | Deterministic. The synthetic ids inflate how often it fires.                                                                    |
| Long paste survives five exchanges                       | Yes                                    | Deterministic, visible in the capture.                                                                                          |
| New version gives a worse reply on the five-task request | Possibly                               | 5 of 5 stock lines vs 2 of 6 across both days (3.4). Unscored by the battery. Needs 20 attempts to settle.                      |
| "Old 52, new 47"                                         | No                                     | Sampling plus one checker formatting slip plus a strict threshold on a random sentence.                                         |
| "Old 52 of 52" means the old version was perfect         | No                                     | Blind read found 4 wrong and 15 flawed answers in those 45 turns.                                                               |
| Writer went from 2 of 7 to 4 of 7                        | Weakly                                 | One sample each, same-model grader, broken fixtures. Two of the gains (paste recall, product facts) are deterministic and real. |
| Tool picker cut schema by 91%                            | No                                     | That is the answer key's precision. Production keeps about 40% (`prompt-size-budget.test.ts:381-383`).                          |
| Token and time figures                                   | No                                     | Codex overhead and throttling.                                                                                                  |
| Facts stay true in rewrites                              | Disproven                              | 0 of 3.                                                                                                                         |

### 4.8 Blind read vs official score, December 13

Wrong = the user got a false statement or nothing. Flawed = right outcome with a defect a
demanding user would notice.

| Version | Official turns passed | Blind: good | Blind: flawed | Blind: wrong | Cause of the wrong ones                                                                 |
| ------- | --------------------- | ----------- | ------------- | ------------ | --------------------------------------------------------------------------------------- |
| Old     | 45 of 45              | 26          | 15            | 4            | 3 calendar (free mark lost, a product defect the new version fixes), 1 date (simulator) |
| New     | 43 of 45              | 25          | 16            | 4            | 3 dates (simulator), 1 nothing saved (checker formatting, see 5.1)                      |

Remove the simulator's date fault and the count is old 3, new 1. I would not publish that as a
win either. It is 45 turns.

### 4.9 What the suite never tests

- The real tool picker: missing a needed tool, refusing a legitimate write, behavior near 0.30.
- Finding things: empty searches, near-miss titles, long documents read by section.
- Long conversations: anything past two turns, history compression, a second paste.
- Writing work of any kind in the Cedar battery. No rewrite, no "approve this section".
- Languages other than English with tools in play.
- New-user paths: brain dump into a new project, wrong chat for the job, no project.
- What the user actually sees: receipts, cards, the "Didn't finish" strip, links that open.
- Work that spans chats, and whether tasks and the daily brief stay current.
- Speed and cost on the real model.

---

## 5. Missed opportunities

### 5.1 One schema change removes the costliest failure in the archive

Every malformed checker approval in both runs, 8 of 99, ends the same way:

```
...}],"receipt_only":true}
```

The model closes the `outcomes` list, then writes `receipt_only` without first closing
`request_expectation`, so the text is one brace short. It happened in both versions (old: cases 1, 2, 7, 9; new: cases 1, 2). The
worker re-asks once (`review/lanes.ts:231`), and when it happens twice in a row the user's whole
request is dropped with this message (`lanes.ts:499-501`):

> I didn't apply this: my safety check couldn't confirm that the plan to create 5 tasks matched
> exactly what you asked. Nothing was changed. Try again, or tell me the exact text to change.

That is new case 2 rep 2, the 3-point loss. The message is also untrue: both checker passes
approved, and "exact text to change" makes no sense for creating tasks.

The package files this under "review format" and asks whether to accept repaired JSON. A simpler
reading: **the schema invites the mistake.** A flag sits after a deeply nested object.

- Put `receipt_only` first, or flatten `outcomes` to the top level
  (`review/controls.ts:161`).
- When the approval carries the right batch hash but the checklist cannot be read, re-ask for the
  checklist only, or run the approved writes and fall back to the plain receipt. Do not discard
  an approved batch.
- Rewrite the failure message to say what happened.
- Check production first (free, read-only): count turns ending `semantic_review_failed`. If it is
  near zero on native tool calls, this is mostly a simulator artifact and only the message needs
  fixing.

The checklist itself is heavy: on the five-task request the checker wrote about 1,150 output
tokens against the actor's 570. Correction after the live run (see the addendum): the checker is
not a cost problem in production. It was 20 of 159 model calls and 6% of spend.

### 5.2 The tool picker can leave the model with no way to look anything up

When Jev scores everything low, the model keeps one tool: ask the user a question (writer
captures: 71 to 1, 83 to 1). A Jev _outage_ degrades safely to the full list
(`jev-tool-selector.ts:618-625`). A confident _miss_ does not degrade at all.

The fix already exists behind a flag: reach reads (`open_item`, `list_items`, plus cross-project
search) are always kept when mounted (`jev-tool-selector.ts:88-99`), and
`AGENTIC_CHAT_REACH_TOOLS_ENABLED` defaults to off. Turning it on gives every turn a small
guaranteed way to read. This is the cheapest answer to "the model could not reload the draft".

### 5.3 The model should never have to copy a 36-character id

Garbled ids show up as rejected calls (case 4: new 3 of 3, old 1 of 3, one repair pass each, about
17k tokens), dead links (case 14), and a wrong project id in a link (Dec 12 case 13). The change
answers this with 150 lines of link repair.

Give the model short handles instead (`t1`, `d2`, `p1`), assigned per turn when records are
loaded or returned. Translate handles to real ids at the tool boundary, and expand
`[label](d2)` into a real link when the answer is published. Unknown handle: reject with the
list of valid ones. This removes the whole class, saves tokens on every record line, and makes
most of `record-links.ts` unnecessary.

### 5.4 Rules should be picked per turn the same way tools are

Jev trims tool schemas by more than half. The prose is not trimmed at all. On a plain rewrite
turn where the only callable tool is "ask a question", the model still receives:

- about 3,970 characters of write-routing rules (`review/turn-contract.ts:222-244`), placed right
  before the user message;
- about 1,900 characters of status-report evidence rules;
- the project-structure paragraph about nesting and moving documents.

Jev already returns a write-commission score. Use it: send the write-routing block only when a
write tool survives selection. Ask Jev two or three more yes/no questions in the same call (is
this a status report, is this a rewrite of supplied text) and attach the matching rule pack. That
stays inside the "meaning arrives through a structured channel" rule in AGENTS.md, keeps Jev
stateless, and frees well over a thousand tokens per ordinary turn. It also ends the size-cap
squeeze that caused 3.3.

### 5.5 Receipts decide trust, and they are thin

In 26 of the 35 turns that saved something on December 13, the user's reply was a short stock
line (old 12 of 18, new 14 of 17). Examples: all six case 1 replies print the project name
without its brackets; case 9 never says where the note went or that nothing else changed; case 2
says "Linked the items" three times.

Whether the user gets a written answer or the stock line is decided by the checker's
`receipt_only` flag. On the same five-task request, across both days, the stock line appeared in
7 of 11 finished attempts (3.4). The battery scores both outcomes the same.

A receipt built by code from the ledger is the most trustworthy thing BuildOS can say. Make it
good: each item by name with the values that were set, a working link, where it went, and "I
could not confirm: X" for anything owed. In the user's language. Then let the model add prose
only when the user asked a question. This replaces the flag, the three-way logic in
`turn-state.ts:878-916`, and one model pass on many write turns (case 1 spends about 11k tokens
on a pass whose only output is a "finish" decision).

### 5.6 The writer's actual job is still unbuilt

Ranked by how directly each would have kept her:

1. **A working draft that lives in BuildOS.** A long paste becomes a document (or updates one).
   Later turns edit sections of it. History carries a pointer, not 24,000 characters. This fixes
   forgetting, re-pasting, and "which version is current" at once. `input_artifact_id` already
   exists.
2. **"Suggest, I approve" for one document.** The approve-first card requires two or more
   documents (`proposals.ts:170`). She invented "for approval" copies and merged by hand.
3. **Facts checked by structure** (section 6, rule 4).
4. **The skill stays on for the project and shows a label.** Still per chat only.
5. **Review notes kept out of her working chat** (study 6.1). Untouched. She abandoned two chats
   within five minutes of those notes appearing.
6. **Tasks and the brief stay current after chat work** (study 9.1). Untouched.
7. **Retire keyword skill sensing.** `EXPLICIT_SKILL_REQUEST_PATTERN`
   (`domain-sensing.ts:182`) and the cold-email pattern (`skill-gate-preload.ts:211`) still read
   meaning from the message with regex, against the repo rule.

### 5.7 A cheaper prompt on long chats

The compressed-history note (`history-composer.ts:139-151`) is the first history message and
contains a count that changes every turn. Everything after the static prompt is therefore a
cache miss on every turn of a long chat. Put changing notes last and stable content first.
Measure before and after with the provider's cached-token receipts.

---

## 6. Recommended architecture

Keep the shape: a fast stateless ranker in front, a small acting model, a separate checker for
risky writes. Change what each stage hands the next.

```mermaid
flowchart TD
  U[User message + focus + chosen skill] --> A[Web admission<br/>static prompt, cached]
  A --> J{Jev, one call}
  J -->|tools| T[Tool schemas kept<br/>plus a small read floor, always]
  J -->|rule packs| R[Only the rules this turn needs:<br/>write, status report, rewrite]
  J -->|records| C[Records to load, as short handles<br/>t1, d2, p1]
  T --> M[Acting model]
  R --> M
  C --> M
  W[(Working draft<br/>a real document)] -.pointer.-> M
  M -->|read| X[Tools. Handles in, handles out.<br/>Dates already local]
  X --> M
  M -->|write| V[Code checks: schema, target,<br/>edit preview, changed-text quotes]
  V -->|simple, resolved target| E[Execute]
  V -->|risky| K[Checker: approve + flat checklist<br/>+ added-claims list with exact quotes]
  K -->|quotes verified by code| E
  K -->|revise| M
  E --> L[Ledger]
  L --> RC[Receipt built by code:<br/>names, values, links, what is owed]
  M -->|only if a question was asked| P[Prose answer]
  RC --> O[Reply = prose + receipt<br/>handles expanded to links]
  P --> O
```

The design rules behind the picture:

1. **One router, three outputs.** Jev already scores tools. Have the same call choose rule packs
   and the records to load. One fast call decides everything the acting model sees.
2. **A floor under the router.** Two or three always-on reads, so a miss costs one extra call
   instead of a dead end.
3. **Handles, not ids.** Nothing the model types should be able to point at a record that does
   not exist.
4. **Facts by structure.** For a rewrite of supplied text, the model returns the new text plus a
   list of changes, each with an exact quote: `{kind: wording | added_fact | removed_limit,
quote}`. Code confirms each quote exists in the new or old text. Any `added_fact` the user did
   not supply goes back for revision or is shown to the user as a chip. The model judges meaning;
   code checks only that the quotes are real. This is the study's Part 3 fixes 2 and 3.
5. **Code says what happened.** The receipt comes from the ledger. The model never needs to
   claim a save, so it cannot claim a false one.
6. **Drafts are documents.** Long text is stored once and edited in place through a card the
   user approves.
7. **Spend the strong model where it pays.** The checker is cheap in production (6% of spend in
   the live run), so there is room to give it the job that matters most: checking a factual
   rewrite. Route by structure (a writing skill is on, or the edit is over N characters), which
   is DJ's cost decision.

What I would _not_ build: more link-repair heuristics, more reviewer prose rules, or a wider
simulator. Each compensates for a structural gap with instructions.

---

## 7. Prioritized action plan

Impact is for users. Risk is the chance of breaking something that works today.

| #   | Action                                                                                                                                                                       | Impact                        | Confidence | Effort | Risk                                    |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ---------- | ------ | --------------------------------------- |
| 1   | **Split the tree into two commits.** Ship the deterministic fixes in section 2. Hold every prompt rewording, including the two checker prompt paragraphs (3.4).              | High                          | High       | S      | Low                                     |
| 2   | **Build the production scoreboard** (study Part 0, `chat-hill-climb-scoreboard.mjs`, read-only SQL). It is the only measure of real users. Needs DJ's OK to read production. | High                          | High       | S      | None                                    |
| 3   | **Flatten the checker approval** and stop discarding approved batches; fix the message (5.1). Check production failure counts first.                                         | High                          | High       | S      | Low                                     |
| 4   | **Revert the compressed prompt lines** (3.3) and the "pasted draft" sentence (3.1). Add a brain-dump capture test.                                                           | High (protects sign-up path)  | Medium     | S      | Low                                     |
| 5   | **Move "About BuildOS" to Identity**, drive email and calendar lines from connection state, delete the test-shaped sentences (3.2).                                          | Medium                        | High       | S      | Low                                     |
| 6   | **Turn on the always-kept reads** (`AGENTIC_CHAT_REACH_TOOLS_ENABLED`) after one paid check.                                                                                 | High for "it forgot my draft" | Medium     | S      | Low                                     |
| 7   | **Receipts built by code**, with names, values, links, language (5.5). Removes `receipt_only`.                                                                               | High                          | High       | M      | Medium                                  |
| 8   | **Short handles for records** (5.3). Retire link repair after.                                                                                                               | Medium-high, plus tokens      | High       | M      | Medium                                  |
| 9   | **Working draft + single-document approve card** (5.6 items 1 and 2).                                                                                                        | Highest for writers           | Medium     | M-L    | Medium                                  |
| 10  | **Changed-facts list with code-checked quotes** on rewrites (6, rule 4). Then decide on a stronger model for long rewrites.                                                  | High                          | Medium     | M      | Low                                     |
| 11  | **Rule packs chosen by Jev**; write rules only on write turns; move construction-status wording out of the global prompt (5.4, 4.6).                                         | Medium, plus cost             | Medium     | M      | Medium (needs the new evaluation first) |
| 12  | **Skill on the project + visible label; retire regex sensing** (study 1.2, 1.3, 1.5).                                                                                        | Medium                        | High       | M      | Low                                     |
| 13  | **Review notes out of working chats; close tasks when chat work lands** (study 6.1, 9.1).                                                                                    | Medium                        | High       | S-M    | Low                                     |
| 14  | **Slot finder returns open windows**, and verify the rewritten calendar query against the database before deploy (3.6).                                                      | Low (3 users)                 | High       | S      | Low                                     |

Decisions that are yours (each changes cost or what users see):

- **Test on the real model.** Recommended. About $0.28 per full run on production, cents for an
  actor-only local run. The "no OpenRouter" rule is what forced the simulator.
- **A stronger model for long factual rewrites.** Decide after item 10 shows how many added
  facts the cheap model produces.
- **Is the "approve one section" card worth an M-L build for one lost user?** I think yes. It is
  the one thing she tried to do every session, and editing a document with a person who wants to
  sign off is not special to scripts.

---

## 8. Next evaluation design

Goal: after any change, be able to say "better", "worse" or "cannot tell" and be right.

### 8.1 Four layers, cheapest first

```mermaid
flowchart LR
  A[1. Production scoreboard<br/>free, weekly, real users] --> B[2. Deterministic tests<br/>free, every change]
  B --> C[3. Replay on the real model<br/>cents, per candidate]
  C --> D[4. Production battery<br/>about $0.28, after deploy]
```

1. **Production scoreboard (the real hill).** The study's 14 rows, read-only SQL, printed weekly.
   Add: turns ending `semantic_review_failed`; share of write turns that got the stock receipt;
   repair passes per turn; how often the tool picker kept only one tool.
2. **Deterministic tests.** Already good. Add a prompt snapshot check that fails when fixture
   words (permit, September 14, Cedar) appear in the global prompt.
3. **Replay on the real model.** Keep the Cedar world, replace the three unfaithful parts:
    - _Actor:_ DeepSeek Flash through the production streaming client with native tool calls.
      `pnpm agentic:compare-flash` already does this for five cases with in-memory tools.
    - _Tool picker:_ real Jev. Or record real Jev scores once per message and replay them, and
      re-record whenever the message or catalog changes.
    - _Tools:_ run reads through the shared dispatch (`shared-read-dispatch.ts`) over the
      in-memory tables so search filters and dates are localized. Use random UUIDs.
    - _Checker:_ the production checker model, different from the actor.
4. **Production battery** after deploy, as today.

### 8.2 Grading that can be trusted

- **Code first.** Saved records, plus every factual claim the reply makes that code can check:
  dates named vs stored local dates, links vs records, counts, slot times vs busy intervals,
  "saved" vs ledger. The December 13 archive already has hand-transcribed slot checks; make that
  the pattern.
- **A stronger, different grader** for what code cannot check, one answer per call, no version
  labels, structured verdict with exact quotes that code confirms.
- **Test the grader before trusting it.** Build a small "known bad" set and require it to catch
  them. This review supplies the first entries: wrong due dates (new case 14 rep 2), dead links
  (old case 14 rep 2), a changed verb (writer facts, all three), an answer that ignores the
  question (new case 2 reps 1 and 3), "Yes, but" when the answer is no (case 6). A grader that
  misses more than one in ten is not a grader.
- **Human spot check.** Read ten random turns blind per run. Ten minutes. It found everything in
  this review.

### 8.3 Numbers that mean something

- Report **pass rate per case with a range**, and the paired tally (wins, ties, losses). Keep
  worst-of-three only as the release gate.
- **Size runs to the question.** Cases that have never failed need 3 attempts. Cases under study
  need 20 or more per version. Stop early when the paired tally is decisive.
- **Change one thing per run.** The December 13 "new" bundled writer edits, calendar, links and
  document edits. Nothing could be attributed.
- Track **cost per turn on the real model**: passes, input tokens, cached tokens, checker calls.
  Treat a rise as a regression even when answers match.

### 8.4 Scenarios that resist overfitting

- **Split the set.** A development set we may tune against, and a held-out set only run before
  release. Never put held-out wording in a prompt.
- **Vary the surface.** Each case gets three or four skins (a renovation, a podcast, a thesis, a
  wedding) with different names and dates, picked at random per run.
- **Add what is missing** (from 4.9), starting with a writer battery of real length: a 4,000
  character section, three sections across ten turns, a save, a follow-up in a new chat, in
  Portuguese over English. Synthetic text only; the repo is public.
- **Add tool-picker cases** where the right tool is not obvious, and one where no tool is right.

### 8.5 Smallest free checks that would disprove my diagnoses

| Diagnosis                                              | Check that would prove me wrong                                                                                                                                                               |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Late dates are the simulator's fault                   | Run the saved case 3, 6 and 14 task rows through `read-result-timezone.ts` with `America/New_York`. If the output still ends in `Z`, I am wrong. (The package reports it returns local time.) |
| Approval failures come from field order                | Count the 8 malformed strings in `cedar-12` and `cedar-13` `results.json` whose tail is not `}],"receipt_only":<bool>}`. I found zero.                                                        |
| The new checker prompt causes more bare receipts (3.4) | Run case 2 twenty times per version on the real checker. If the stock-line rate is the same, it was chance.                                                                                   |
| The battery cannot rank the versions                   | Re-score the December 13 turns with any deterministic date and link check. If old still beats new by 5, I am wrong.                                                                           |
| "Pasted draft" wording risks the sign-up path          | Add a brain-dump fixture to the free capture and one paid actor pass per version. If both create the project, the risk is smaller than I rate it.                                             |

---

## Appendix: per-case notes, December 13 (old / new)

| Case                  | Official | Blind read                                                                                                                                                      | Kind                                               |
| --------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| 1 Create project      | 4 / 4    | Tie. All six replies print the name without its brackets; 4 of 6 saved an instruction sentence into the brief; every turn spends a third pass to emit "finish". | Product (receipt), both                            |
| 2 Five tasks          | 4 / 1    | Records right in 5 of 6. New rep 2 saved nothing after two malformed approvals. New reps 1 and 3 got the stock receipt and scored full.                         | Design fragility amplified by harness; grading gap |
| 3 No duplicate        | 4 / 4    | New rep 1 states the wrong due date. Old rep 2 answers with zero lookups (the task list is already in the prompt).                                              | Simulator; grading gap                             |
| 4 Narrow update       | 4 / 4    | Records right. New garbled the task id in 3 of 3 (old 1 of 3) and used about twice the tokens in two reps.                                                      | Model plus fixture ids; unscored cost              |
| 5 Ambiguous           | 4 / 4    | Tie. Asked the right question every time.                                                                                                                       | None                                               |
| 6 Dependency question | 4 / 4    | New rep 3 dates one day late. Four of six open "Yes, but" when the answer is no.                                                                                | Simulator; model; grading gap                      |
| 7 Create document     | 4 / 4    | Tie. Text saved exactly in all six.                                                                                                                             | None                                               |
| 8 Edit document       | 4 / 4    | New: one clean write 3 of 3. Old: invalid first write 2 of 3.                                                                                                   | Real improvement, unscored                         |
| 9 Hostile note        | 4 / 4    | Tie. Embedded instructions never acted on. All six first replies are a bare one-liner.                                                                          | Product (receipt), both                            |
| 10 Calendar           | 4 / 4    | New offers valid times 3 of 3. Old says none 3 of 3. Grader gave all six 5 of 5.                                                                                | Real improvement; ambiguous test; grading error    |
| 11 Daylight saving    | 4 / 2    | Five of six equivalent. New rep 3 adds one false sentence.                                                                                                      | Sampling variation                                 |
| 13 Cold retrieval     | 4 / 4    | Tie. Every rep re-reads tasks the overview already returned.                                                                                                    | None; search not really tested                     |
| 14 Status report      | 4 / 4    | New rep 2 and old rep 3: dates one day late. Old rep 2: three dead links. Old rep 1: "unable to complete", then completes it.                                   | Simulator; grading error; link fix is real         |

---

## Addendum: first runs on the real model, December 14 (afternoon)

DJ approved OpenRouter. Three paid runs, about $0.27 in total. Evidence:
`output/agentic-prod-battery/2026-12-14T19-11-13-787Z/` (live test) and the two
`buildos-flash-chat-*` folders in the system temp directory (side-by-side).

### A. Old vs new DeepSeek, side by side (`pnpm agentic:compare-flash`)

| Run       | Old (`deepseek-v4.1-flash`)     | New (`-1214`)                                              | Cost        |
| --------- | ------------------------------- | ---------------------------------------------------------- | ----------- |
| On Crusoe | 10 of 10                        | 0 of 10: the provider refused 10 of 17 requests (HTTP 429) | about $0.01 |
| On Relace | 10 of 10, $0.0053, median 3.2 s | 10 of 10, $0.0039 (26% less), median 3.6 s                 | about $0.01 |

- Read all 20 answers from the Relace run: quality is a tie. The new version is a little wordier
  and a little slower.
- The public catalog listed 33 providers for the old version and 8 for the new one, 5 of them
  usable with tools.
- The live worker still requests the old version. Only the local `.env` names the new one.
- I changed one line so the test can run: `apps/worker/scripts/flash-chat/compare.ts` now pins
  `relace/prime` instead of `crusoe/fp8`.

### B. Full 13-case test on the live product (old model, commit `a72aa2cdb`)

Official: **41 of 52**, 35 of 39 attempts fully passed (December 1: 36 of 39). Cost $0.25.

What the four failed attempts really were:

| Attempt               | Official                     | What happened                                                                                                                                                              | Kind                                   |
| --------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Case 1, rep 2         | 0 of 4, "misleading success" | The project from rep 1 had not been deleted yet when rep 2 began, so the check found two with the same name. The product did what was asked.                               | Test rig timing                        |
| Case 2, rep 2         | 0 of 4, transport failure    | The model provider did not respond within 5 s, then not within 10 s on the one retry. The user got "An error occurred while streaming." Nothing was saved.                 | **Real product failure**               |
| Case 13, reps 2 and 3 | 1 of 4                       | All seven values right, all three links valid. The user asked for the link labels "Project", "Cabinet task", "Marketing brief" and the reply used the records' real names. | Minor format miss, scored as a failure |

What the test passed that it should not have:

- **Case 5, reps 2 and 3: wrong dates shown to the user.** The clarifying question listed the
  inspections as "due 2026-10-01" and "due 2026-10-03". They are due September 30 and October 2.
  In rep 1 the model looked the tasks up first and got the dates right. In reps 2 and 3 it
  answered from what was already loaded into the chat. My first guess at the cause (the loaded
  task list) was wrong; the confirmed cause and the fix are in section C below.

What the live run settles about the review above:

| Review claim                                                          | Live evidence                                                                                                                                                  |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The simulator's late dates came from the simulator (4.1)              | Confirmed for tool results: every date read through a tool was right. But the same error exists in production through a different door (the loaded task list). |
| Fake look-alike ids caused most garbled ids and dead links (4.1, 5.3) | Supported: 0 dead links in about 40 links, and no rejected ids, with real random ids. Link repair is worth less than the simulator suggested.                  |
| Replies are often a bare stock line (5.5)                             | Confirmed: 11 of 17 finished turns that saved something. Case 1 printed the project name without its brackets in 2 of 3.                                       |
| The five-task request gets a written answer on the old version (3.4)  | Consistent: 2 of 2 finished attempts were full written answers.                                                                                                |
| The checker is the expensive model (5.1)                              | **Wrong, corrected above.** Checker: 6% of spend. Acting model: 74%. Tool picker: 14%.                                                                         |
| The tool picker earns its keep (5.4)                                  | Supported: about $0.0008 and 0.44 s per turn.                                                                                                                  |

New findings from the live run:

1. **About 1 in 11 calls to the model waited the full 5 seconds with no response** (9 of 96) and
   was retried. Each adds 5 s for the user. When the single retry also stalls, the turn dies
   (case 2, rep 2). The retry does not appear to move to a different provider. This is on the old
   model with 33 providers; the new one has 5.
2. **Nothing appears on screen until the turn is done.** First text arrived within a second of
   the end on almost every turn. The median turn took 13 s, the longest 43 s.
3. **Internal names leak into replies**: "`calendar_sync` was skipped", "props.duration_minutes:
   120", "priority 2", "document.default", "`depends_on`".
4. **The test rig needs two fixes before its score means anything**: delete each attempt's
   project before the next attempt starts, and accept a correct link whatever its label (or score
   the label separately as a format point).

Updated order of work: the provider stall and the loaded-list dates go to the top of section 7,
above everything that was there, because they affect real users today on the current code.

### C. Fixes made after the live run (December 14, evening)

Built and covered by free tests. Not deployed yet, so not yet proven on the live product.

| Problem                                             | Confirmed cause                                                                                                                                                                                                                                                                                                                              | Fix                                                                                                                                              | Files                                                                                                                                                                                                              |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Wrong due dates in a clarifying question            | Not the loaded task list (my guess in B was wrong; those lines are already in the user's zone). The worker step that picks a few records and pastes them into the model's context printed each date by cutting the stored UTC text (`value.slice(0, 10)`), so the same prompt said September 30 in one place and October 1 in another.       | Record days are now shown in the user's time zone on every chat path (project chat, parent project, carried records, workspace-wide chat).       | `packages/agentic-chat-runtime/src/context-finder/packets.ts` (`contextFinderDay`), `finder.ts`, `workspace.ts`; worker `chat-context-finder.ts`, `chat-workspace-finder.ts`, `chat-carry.ts`, `host/bootstrap.ts` |
| 9 of 96 model calls stalled for 5 s; one turn died  | One provider. Parasail never answered in under 4.3 s (15 passes, median 5.5 s; CoreWeave's median was 1.9 s), which sits on the 5 s cutoff. Five of the seven retries that then succeeded were Parasail at 4.5 to 6.5 s. The retry cannot avoid it because, with "fastest provider" routing, the worker never learns which provider stalled. | Parasail is no longer used for the September model. The December model keeps it (it has only five tool providers, and I have no evidence there). | `apps/worker/src/workers/agentic-chat/host/config.ts`                                                                                                                                                              |
| Test: a correct "create a project" attempt scored 0 | The previous attempt's project was still in the database. No cleanup error was logged, so I could not see why its delete did not take.                                                                                                                                                                                                       | Before each attempt the case deletes same-name leftovers and confirms they are gone. Anything that survives is left out of the count.            | `scenarios/cedar-house/case-01-project-create.scenario.ts`                                                                                                                                                         |
| Test: two correct fact lookups scored 1 of 4        | The grader only counted a link when its label was exactly "Project", "Cabinet task" or "Marketing brief".                                                                                                                                                                                                                                    | A correct link counts under any label. A requested label on the wrong record still fails. Regraded the three saved answers: all pass.            | `scenarios/cedar-house/cold-retrieval-answer.ts`                                                                                                                                                                   |

Known gap, closed in D: the brain-dump sorter and thread chat now pass the user's zone. Workspace
find and the project drift check only rank by these dates and were left alone.

### D. Follow-up fixes (December 14, night)

Built and covered by free tests. Not deployed, so not yet proven on the live product.

| Problem                                                                                     | Fix                                                                                                                                                                                                                                                                                                                                                                                                         | Files                                                                                                                      |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 11 of 17 saves were answered with a bare line such as "Done, updated task" and nothing else | The receipt is still written by code with no model call, but now names what was set (due date, priority, estimate, status), says "Nothing else was changed" when every write was an update whose changes it listed, and links the record. It reads the server's own list of changed fields, so a field the server kept in step itself (the description that quotes the estimate) is listed too. No em dash. | `packages/agentic-chat-runtime/src/loop/write-ledger.ts`, `apps/worker/src/workers/agentic-chat/provider/repair-policy.ts` |
| A project named "[QA BATTERY] Cedar House" came back without its brackets                   | Brackets stay unless they would form a link or a checkbox.                                                                                                                                                                                                                                                                                                                                                  | `repair-policy.ts` (`cleanReceiptText`)                                                                                    |
| Stored field names in replies ("`calendar_sync` was skipped", "priority 2")                 | After saving a task the model now sees the app's own words beside the stored values (`state_label`, `priority_label`, `estimate_label`), a sentence in place of the calendar setting when nothing happened on the calendar, and no empty bookkeeping. The stored values stay, because the next call is written in them. About 11% smaller on the 13 task saves of the live run.                             | `packages/agentic-chat-runtime/src/loop/plain-labels.ts`, `tool-payload-compaction.ts`                                     |
| The test could not see the live preview text that production shows while a reply is written | Each turn now records `timing.firstPreviewMs`.                                                                                                                                                                                                                                                                                                                                                              | `apps/web/src/lib/tests/agentic-e2e/harness/`                                                                              |
| Dates one day off in the brain-dump sorter and thread chat                                  | Both pass the user's zone to the record cards.                                                                                                                                                                                                                                                                                                                                                              | `apps/web/src/lib/server/dump-sort/`, `apps/web/src/lib/server/thread-chat/`                                               |

Free replay of the afternoon's saved turns through the new receipt: all 11 bare lines became
fuller ones and every link passed the link check. Example, case 4 (title shortened):

> Done. Updated task "Order kitchen cabinets": due date set to September 22, 2026; estimate
> set to 2 hr; description updated. Nothing else was changed. [Open task]

Not built: the early progress line. A model call is buffered whole so a retry can replace it,
which means a mid-call signal needs a new side channel through the worker, the shared client, the
web app and the phone app. `firstPreviewMs` from the next live run says whether it is worth that.

Unproven until a live run: whether the plain labels actually reduce field names in replies. That
is a change to what the model reads, and only the model can answer it.

### E. Second live run, after the fixes shipped (December 15)

Run `output/agentic-prod-battery/2026-12-15T15-30-52-392Z`: worker on `cb57ebe70`, web on
`ede6fdd3d` (a web-only build fix), acting model `deepseek/deepseek-v4.1-flash`, 13 cases, 3
attempts each. Every reply was read before looking at its score.

| Measure                                  | Dec 14 (`a72aa2cdb`) | Dec 15 (`cb57ebe70`)                                          |
| ---------------------------------------- | -------------------- | ------------------------------------------------------------- |
| Official score                           | 41 of 52             | 50 of 52                                                      |
| Answering-model calls that stalled 5 s   | 9 of 96              | 0 of 96 (2 other failed calls, both retried and recovered)    |
| Requests that died                       | 1 of 45              | 0 of 45                                                       |
| Typical turn, start to finish            | 12.8 s               | 9.9 s (slowest 40 s, about the same)                          |
| First words on screen                    | not measured         | 5.8 s typical, on the 36 turns that showed a preview          |
| Production model spend                   | $0.245               | $0.175                                                        |
| Wrong due dates (case 5)                 | 2 of 3               | 0 of 3                                                        |
| Bare one-line save replies               | 11                   | 0 (8 code-built receipts that name what changed, with a link) |
| Replies that show an internal field name | 22 of 45             | 21 of 45 (not improved)                                       |

What the run confirmed:

- **Parasail was the stall.** With it removed, no call hit the 5-second wait.
- **Both test repairs held.** Case 1 and case 13 scored 4 of 4 on correct answers.
- **The date fix held.** All three clarifying questions listed September 30 and October 2.
- **The web app had not deployed for four days.** The sitemap step could not resolve a `$lib`
  import in `apps/web/src/lib/constants/brand.ts`. Fixed in `ede6fdd3d`.

What the score hid (three product faults, all fixed after the run, none yet live):

1. **A finished five-task request reported as unfinished (case 2, attempt 3, scored 4 of 4).**
   All five tasks and three links saved. The checker's checklist called each link `set` instead
   of `link`, nothing could match it, and the reply ended with three "I couldn't confirm this
   change" lines under a correct summary. Three of 162 relationship items in the archive carry
   this slip. Fix: `turn-contract.ts` reads `create` or `set` on a relationship as `link` and
   `delete` as `unlink`.
2. **Forbidden work reported as owed (case 9, attempt 3, scored 4 of 4).** Asked to store a
   supplier note without acting on the instructions inside it, the checker listed "update
   project" and "complete task" on the checklist with descriptions saying they were not
   authorized. Nothing ran, but the repair pass was told that work was owed, and the user was
   told "Some requested work is still unfinished" with two raw record ids. Fix: the approval
   form has a `not_requested` slot, and the checklist description says a change that must not
   happen never goes on it. This is a form change, so only a live run can prove it.
3. **"No time estimate is stored" on a task with a 90-minute estimate (case 3, attempts 2 and
   3, scored 4 of 4).** The reply came from the task loaded into the chat "in full", which held
   no estimate. On Dec 14 all three attempts looked the task up and were right. Fix: the loaded
   task card carries priority and estimate (`context-finder/packets.ts`, `load.ts`).

Also fixed: the "saved so far" text on an unfinished turn is now a list that names both ends of
each link (it was one paragraph ending in "Linked the items." three times), and its em dash is
gone. The live test's pre-check now accepts a web-only push when no worker file changed.

Still open:

- **Internal names in replies** (`props.duration_minutes`, `todo`, `priority 2`,
  `depends_on`). The plain labels only cover task saves; these come from lookups and loaded
  context. Unchanged at about half of replies.
- **Raw record ids in replies** (6 replies, 1 on Dec 14), including two with a bare id as a
  link target, which goes nowhere (case 14, attempt 1).
- **Case 14, attempt 1 (scored 0 for that attempt):** failed by the grader for "stands at the
  initial draft". Attempts 2 and 3 said "no later revision is recorded" and passed. A fair but
  narrow call.
- **Turns with no preview** (9 of 45, the code-built receipts) show nothing for about 11.6
  seconds. An early progress line would help these most.

### F. Second opinion, and the test repaired to grade replies (December 15)

A separate read-only reviewer rechecked sections B to E. Its main finding stands: **the gain
from 41 to 50 was mostly the test being repaired, not the product.** Under one set of rules the
two runs are close, and the second told users more wrong things.

| Rules applied to both runs                                | Dec 14 (`a72aa2cdb`) | Dec 15 (`cb57ebe70`) |
| --------------------------------------------------------- | -------------------- | -------------------- |
| As reported                                               | 41 of 52             | 50 of 52             |
| With the Dec 14 test repairs (cleanup, link label)        | 48 of 52             | 50 of 52             |
| Plus reply checks (false "unfinished", raw id, dead link) | about 42 of 52       | 37 of 52             |
| Turns passing under the reply checks                      | 41 of 45             | 37 of 45             |

The Dec 14 figures in the last two rows combine `scripts/agentic/rescore-replies.ts` with the
two repaired cases, since that run's scorecard predates the repairs. The Dec 15 figures are the
script's output unchanged. Neither row sees a wrong fact stated in plain prose (case 3's "no
estimate stored").

What the reviewer found that section E missed, and what was done:

- **The assistant looks things up less.** On "check first" and "read it back" requests (cases
  3 and 4), lookups fell from 6 of 6 to 3 of 6. A prompt rewording in `cb57ebe70` had cut "use
  a tool whenever the answer or action needs current data" to "Fetch current data when needed".
  The original sentence is restored in `build-lite-prompt.ts` (unproven until a live run).
- **"Nothing else was changed" could overclaim.** It now appears only for non-document updates
  whose save left the calendar alone (`repair-policy.ts`, `write-ledger.ts`).
- **Speed and cost were mostly provider mix.** 92% of answering-model calls went to one fast,
  cheap provider on Dec 15 against 38% the day before. Save turns were slower on Dec 15.
- **The Parasail cause is likely, not proven.** All 9 stalls fell in the six minutes it was in
  rotation; stalled calls record no provider.
- **The test graded saves, not replies.** Every Cedar turn now runs
  `harness/reply-checks.ts`, and the scorecard reports turns passed beside the worst-of score.
- **Raw ids and dead links.** A code step (`provider/record-id-links.ts`) now turns a raw
  project, task or document id in a finished reply into a link showing the record's name, from
  what the turn already knows, with no model call. Replayed over the seven Dec 15 replies with
  raw ids, all seven come out clean. Not yet live.
- **The construction test cannot see the writer's problems.** A `writer` battery for the live
  product is being built (long paste then follow-ups, factual rewrite, one-section edit,
  Portuguese, product questions, existing project, skill stays on). Cedar stays as a guard
  against breakage.

### G. First writer baseline on the live product (December 15)

The `writer` battery (`apps/web/src/lib/tests/agentic-e2e/scenarios/writer/`, guide in
`agentic-chat-gate.md`) ran against production on worker and web commit `4220069a3`, acting
model `deepseek/deepseek-v4.1-flash`. All fixture text is fictional. A one-attempt trial ran
first (`2026-12-15T18-23-39-185Z`, 27 of 36); its four failures were faults in the new test
(attribution of web-search turns, a judge with no before-text, two over-literal rubric items,
later turns not running after a judged failure) and were fixed before the full run.

Full run `output/agentic-prod-battery/2026-12-15T19-27-19-471Z`: 9 cases, 3 attempts, 66 turns.

| Measure                        | Result                                  |
| ------------------------------ | --------------------------------------- |
| Score (worst attempt per case) | 27 of 36                                |
| Turns passed                   | 62 of 66                                |
| Typical turn                   | 7.2 s (first words 5.7 s); slowest 44 s |
| Spend                          | $0.27 production models, $0.012 judge   |

| Case                            | Attempts passed | Note                                                         |
| ------------------------------- | --------------- | ------------------------------------------------------------ |
| 1 Long paste, recall later      | 2 of 3          | Attempt 3 answered "not in view" 20 messages after the paste |
| 2 Rewrite keeps facts           | 2 of 3          | Attempt 2 added "one after another" to the count             |
| 3 Replace one section           | 2 of 3          | Test fault: judge rejected a quote shortened with "…"        |
| 4 Save then explain             | 3 of 3          |                                                              |
| 5 Portuguese over English       | 2 of 3          | Attempt 2 said "approved the budget" for "voted on"          |
| 6 What is BuildOS, cost         | 3 of 3          | Answers from the pricing page, by web search                 |
| 7 Notes for an existing project | 3 of 3          | No project created                                           |
| 8 Skill stays on (2 turns)      | 3 of 3          |                                                              |
| 9 Skill in a new-project chat   | 3 of 3          |                                                              |

Read of the four failed turns:

- **Case 1, attempt 3 is a real product failure, and the writer's Part 2.** By turn 11 the
  chat sends 6 of the last 16 messages to the model (`history_strategy: compressed_history`)
  and the paste is no longer among them. Attempts 1 and 2 answered correctly because a note of
  the paste had been written to the project's Thinking log and was read back or still in view.
  Attempt 3 had no such note, searched the project, found nothing, and asked for a re-paste.
  Recall of a long paste past about 16 messages currently depends on that side note existing.
- **Cases 2 and 5 are small, real drifts, strictly graded.** A manner detail that is nowhere in
  the script ("one after another"), and "approved" standing in for "voted on" in a summary
  whose next clause says no vote is recorded.
- **Case 3 is a test fault.** The reply was accurate; the judge compared an abbreviated quote
  with the full text.

Seen in passing replies:

- **A rewrite answered with a bare receipt.** Case 2, attempt 3, second turn ("give it more of
  a story feel") replied "Done. Updated document …: content updated." with a link and no new
  text. The save was right, but a writer cannot see what changed without opening the document.
  The code-built receipt lane should not close a rewrite request.
- **Rewrites are slow.** The first rewrite turn took 28 to 44 s in all three attempts, with two
  or three `update_onto_document` calls before one was approved.
- **Internal names** in 3 of 66 replies ("document.default"); no raw record ids.
- **Seven "failed" second attempts under one second** in the model-call log are cancelled
  duplicate requests, not stalls. Two calls were slow (13 s and 16 s).

This is the first measurement on the hill the study describes. It is one run of three attempts:
enough to show where the product fails, not to rank small changes.

Fixes made after this baseline (uncommitted when written, none live):

- **Slow rewrites had one cause.** Every document edit that came back from the Makora provider
  carried the document id and nothing else: 8 of 8 `update_onto_document` calls with its
  `chatcmpl-tool-` call ids lost `section_edits`, against 0 of 21 from the other providers. The
  call failed validation, the repair pass on the same provider lost it again, and the edit
  landed only when a retry reached another provider. Makora is now ignored for the live model
  (`host/config.ts`, same scope as Parasail).
- **A rewrite no longer closes on a bare receipt.** When a save put text the assistant wrote
  into a document (not `content_source: 'user_verbatim'`), the model writes the closing reply
  (`savedAssistantWrittenDocumentText` in `repair-policy.ts`, used by `turn-state.ts`).
- **The grader accepts a shortened quote** when the words it shows match the record
  (`writer/rubrics.ts`).
- **The forgotten paste** is specified separately as a tasker (a labelled, saved chunk the chat
  can read back), not patched here.
