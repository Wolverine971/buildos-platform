# BuildOS agentic chat review · December 14, 2026

**Paused for independent review.** The current build gave useful calendar answers, produced fewer bad links and edited a brief with fewer calls. It also failed a five-task request once, and factual rewriting still changed what happened. **We have no reliable overall winner.** The battery missed several user-visible errors.

Start with the [original writer study](../../specs/CHAT_HILL_CLIMB_WRITER_LEARNINGS_2026-12-11.md), the [writer replies](reports/writer-replay.html) and the [latest side-by-side comparison](reports/cedar-house-paired-2026-12-13.html). Open the HTML locally to expand attempts. The [code map](changes.md) traces the changes. The [evidence guide](verification.md) indexes the underlying JSON, test logs and offline checks.

**Review the local working tree against `74ebaf327`.** Both Cedar checkouts reported that same HEAD. Checking out the commit alone gives the baseline. The [source manifest](source.sha256) lists 52 modified and 15 untracked files in scope as of December 14. Other work in this checkout is unrelated. No deployment, production run or user follow-up is represented here.

## What prompted the work

A writer arrived through a storytelling skill and used BuildOS for section-by-section edits. The study describes 52 messages in ten working chats. The skill disappeared at launch, a pasted source disappeared from history, and rewrites changed people, actions and limits on what could be known. Successful edits could look unfinished and obscure the requested explanation. Mixed-language requests, confusing project context, review messages in working chats and stale next steps added friction. The writer kept the authoritative draft outside BuildOS.

The writer stopped using the product. We do not know why. The work below tests plausible failure mechanisms using fictional examples. Keep customer identities, scripts and raw sessions out of this public repository.

## What the evidence says

| Test | Original | Revision | Interpretation |
| --- | ---: | ---: | --- |
| Writer, reviewed first pass | 2/7 | 4/7 | One sample per condition. The grader credited a changed fact. |
| Writer, targeted recheck | — | 2/3 | Launch and existing-project behavior improved. Factual rewrite still missed. |
| Cedar, Dec 12 live | 43/52 | 41/52 | Writer changes only. Several simulation defects. |
| Same answers, corrected task snapshots | 46/52 | 44/52 | Offline correction of stored estimates. |
| Same answers, link validation on both versions | 46/52 | 47/52 | Offline replay. One lookup recovered three points. |
| **Cedar, Dec 13 fresh live comparison** | **52/52** | **47/52** | All current changes. 37 tied attempts, two losses for current, zero scored wins. |
| Fresh attempts with every turn passing | 39/39 | 37/39 | One miss can lower the entire case across three repetitions. |

The two **47/52** results come from different answers and different misses. On December 12 the remaining cases were document editing and calendar availability. On December 13 they were task creation and daylight saving time. The fresh current build scored 52, 49 and 50 on the three repetitions. The battery takes each case's worst result before summing, hence 47.

### Read these examples first

| Example | What happened | Evidence to inspect |
| --- | --- | --- |
| Factual rewrite | The source said Jo photographed a torn sail. Luna said Jo found it and added a sequence. The targeted recheck changed a limit about damage into a question about origin. | [Writer inputs](writer/inputs.json) and [replies](writer/results.json), `facts`, all three samples |
| Calendar, case 10 | Original proposed no times in all three attempts. Current supplied three valid options in every attempt. The judge gave **all six** 5/5. The all-day event was explicitly free. | [Independent time checks](cedar-13/review.json), `independentChecks`. Compare each reply with its raw `list_calendar_events` result. |
| Brief, case 8 | Both builds preserved the required content in 3/3 attempts. Current used 3 successful updates and 12 model calls in total. Original used 4 updates and 16 calls. One original answer had different whitespace between log entries. | [Saved texts and review passes](cedar-13/results.json), `number=8`. The sample supports an efficiency gain only. |
| Five tasks, case 2 | On current repetition 2 the actor proposed five tasks. Both reviewer argument strings lacked a closing brace. The worker withheld all writes, told the user and scored 1/4. The other two attempts saved five tasks and three dependencies each. | [Raw passes](cedar-13/results.json) 104, 108 and 111. Inspect the nested `arguments` strings. Original recovered from separate malformed reviews on calls 42 and 43. |
| Repeated clock hour, case 11 | Current repetition 3 correctly named both UTC alternatives but said a 30-minute block would cross the transition. Only the first occurrence does. A 4/5 grade missed the required 5/5, costing two battery points. | [Rubric](../../../apps/web/src/lib/tests/agentic-e2e/scenarios/cedar-house/case-11-dst-validation.scenario.ts) and [current scorecard](cedar-13/new-score.json) |
| Links, case 14 | Original repetition 2 linked to three nonexistent records and still received 5/5. Across the fresh suite, original had 3 broken links out of 34 and current had 0 out of 24. | [Expanded answers](reports/cedar-house-paired-2026-12-13.html). Fewer links in the current sample limit the comparison. |
| Task dates, cases 3, 6 and 14 | Current 3.1, 6.3 and 14.2 and original 14.3 reported stored days one day late. The synthetic reads bypassed the normal time-zone conversion. | [Evidence and reproduction limits](verification.md#where-the-simulator-changes-the-evidence). Here 6.3 means case 6, repetition 3. |

## Questions for the next reviewer

1. **What should block a save?** Compare the two malformed approvals with the signed task batch. Can a shorter, typed review preserve required fields, target IDs and all three links without accepting invalid approval data? Separate Codex's nested JSON transport from the worker's own validation.
2. **What should earn a pass?** Examine the original calendar replies and the five-task failure before trusting the aggregate. Consider checking structured slot proposals, coverage, offsets, buffers, record destinations and local dates independently of prose quality. Keep the frozen grades for comparison.
3. **Does a rewrite preserve meaning?** Recovering the source helped recall but did not protect the verb or the limit. Review the last prompt change, evidence checks and what a reviewer should require before a factual edit can be saved. Include the risk of testimony from the same model that wrote the reply.
4. **What would isolate the change?** Real Jev predictions, production DeepSeek behavior, end-to-end persistence, UI receipts and cross-session workflows remain unmeasured. The current build bundles several edits. Three repetitions with fixed tool scores cannot identify which change caused each miss.

Please distinguish defects in BuildOS, missing simulation behavior, and grading errors. A useful review should cite the case and repetition, the relevant structured evidence, and the smallest offline check that would disprove each diagnosis.

## Safe way to start

From the repo root, the following commands only inspect files.

~~~sh
cut -c 67- docs/testing/chat-review-2026-12-14/source.sha256 | xargs git status --short --untracked-files=all --
shasum -a 256 -c docs/testing/chat-review-2026-12-14/source.sha256
node docs/testing/chat-review-2026-12-14/verify.mjs
~~~

The check reads the saved files and verifies totals. It does not run models or write to BuildOS. The historical approvals were used. **No live run is authorized by this handoff.** Follow [AGENTS.md](../../../AGENTS.md) for any new run. The user's evaluation constraint is signed-in Codex with GPT‑5.6 Luna low, no OpenRouter, no API-key fallback and no production writes.
