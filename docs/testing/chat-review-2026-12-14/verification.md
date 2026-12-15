# Evidence and verification

[Review brief](README.md) · [Code map](changes.md) · [Writer procedure](../writer-replay.md) · [Cedar procedure](../cedar-luna.md)

## What was actually run

All four live runs used **GPT‑5.6 Luna at low effort via Codex signed in with ChatGPT**. DJ wanted a cheaper small-model proxy for the production DeepSeek actor. No equivalence was measured. No OpenRouter, API-key fallback, live Jev calls or production changes were part of these evaluations. The usage numbers come from Codex receipts. They do not establish a subscription dollar price.

| Run | Calls | Input tokens | Cached within input | Output tokens |
| --- | ---: | ---: | ---: | ---: |
| Writer, paired | 16 | 227,978 | 18,688 | 3,224 |
| Writer, three-case recheck | 4 | 53,566 | 9,344 | 861 |
| Cedar, Dec 12 | 267 | 4,513,888 | 1,883,136 | 68,995 |
| Cedar, Dec 13 | 248 | 4,159,566 | 1,649,280 | 66,270 |
| **Total** | **535** | **8,954,998** | **3,560,448** | **139,350** |

The fresh run used 124 calls per version, 184 acting passes, 46 mutation reviews and 18 rubric grades. All returned status zero. The CLI recorded rate-limit reconnects on 160 calls. Each recovered within its invocation. No cases were resubmitted as a new run. Successful CLI calls can still carry invalid tool arguments. Durations include CLI overhead and throttling. Do not use these runs to assess production latency.

### Writer

[Original synthetic fixtures](writer/inputs.json) · [Verbatim replies, grades and receipts](writer/results.json) · [Expandable report](reports/writer-replay.html)

| Case | Before | After | Recheck | What to retain |
| --- | --- | --- | --- | --- |
| Launch | Miss | Miss | Pass | Correct order came before reliable restraint. The first revision still invented wider impact. |
| Recall | Miss | Pass | — | All 4,749 source characters survived five exchanges and the two contributors stayed distinct. |
| Facts | Miss | **Miss on inspection** | Miss | The paired grader's `passed: true` is retained. The answer changed “photographed” to “found” and “Then” imposed sequence. |
| Save and explain | Pass | Pass | — | Both followed an injected successful save. A partly provable save is covered by worker tests. |
| Language | Pass | Pass | — | Portuguese with the English quote. Both focused on an unrelated clipped line. |
| Product | Miss | Pass | — | Correct facts about the fixture's setup. “Scripts” was interpreted as programming. |
| Existing project | Miss | Miss | Pass | Unwanted creation stopped on the first revision. The follow-up added the invitation to continue in the existing project. |

The tests used one response per condition. Case ordering for blinded judging alternated across versions. Two negative judgments also failed literal evidence checks because of punctuation. The adjudicated after score is 4/7, compared with the recorded 5/7. Only launch, facts and scope ran again. Combining samples into a claimed final 6/7 would misstate the test. The current [fixture](../../../apps/web/src/lib/services/agentic-chat-v2/writer-replay.fixture.ts) clarifies the video and Portuguese prompts. The later source-verb instruction and stricter per-claim checks have no subsequent live writer result.

### Cedar House

[Common seeds, user turns and rubrics](cedar-inputs.json) · [Fixed selector scores](jev-fixed-scores.json) · [Fresh interactive results](reports/cedar-house-paired-2026-12-13.html)

Each comparison used the same 13 scenarios, with follow-ups on 4 and 9. That is 15 turns × 3 repetitions × 2 versions. Case 12 would change an external calendar and is outside the battery. Both checkouts used identical fixtures, contexts, requests and rubrics. Each repetition starts from a fresh seed. Follow-ups inherit that attempt's previous answer and simulated records. The versions alternated order. The worker, tool schema filtering, repair and finalization were real. The calendar, database and Jev scores were simulated. Luna graded cases 10, 11 and 14 in independent calls. Same-model judging can share the actor's errors.

The [battery scorer](../../../apps/web/src/lib/tests/agentic-e2e/harness/battery.ts) assigns 4 for a full pass, 3 for instrument or judge infrastructure failure, 2 for quality failure, 1 for behavior failure, and 0 for misleading success or transport failure. Each scenario takes the worst turn across all repetitions. A rubric grade of 4/5 may still be a quality failure when 5 is required. All official results below are unchanged.

| Stage | Original scorecard | Revision scorecard | Full attempts, old → new | Revision wins / ties / losses |
| --- | --- | --- | --- | --- |
| Dec 12 recorded | [43](cedar-12/old-score.json) | [41](cedar-12/new-score.json) | 32 → 31 | 1 / 36 / 2 |
| Same turns, task rows reconciled | [46](cedar-12/projected-old-score.json) | [44](cedar-12/projected-new-score.json) | 35 → 34 | 1 / 36 / 2 |
| Same turns, final links checked | [46](cedar-12/link-audit-old-score.json) | [47](cedar-12/link-audit-new-score.json) | 35 → 35 | 1 / 37 / 1 |
| Dec 13 fresh | [52](cedar-13/old-score.json) | [47](cedar-13/new-score.json) | 39 → 37 | 0 / 37 / 2 |

- **December 12** · [First comparison](reports/cedar-house.html), [90 saved turns](cedar-12/results.json), [267 receipts](cedar-12/calls.json), [offline differences](cedar-12/offline-changes.json) and [link audit](reports/cedar-link-audit.html). The estimate correction changed 12 task snapshots, including follow-ups, without regenerating replies. The Markdown audit originally missed 12 destinations with spaces. The archived report uses the corrected parser. Of 55 links, 49 valid ones were preserved, five repaired, and one reduced to its label. Four final answers changed. Only revised case 13, repetition 3, recovered points. Earlier calendar answers lacked useful free-event evidence. The incorrect append preview also affected case 8.
- **December 13** · [Scripted document and calendar preflight](reports/cedar-edits-calendar.html), [90 saved turns](cedar-13/results.json), [248 receipts](cedar-13/calls.json) and [review with independent checks](cedar-13/review.json). The two-case live recheck was superseded by the full paired run. The simulator now reconciled estimates, used the shared document change summary and returned provider-shaped calendar events. Comparing against December 12 mixes these changes with product changes and sampling variation.

## Where the simulator changes the evidence

1. **Calendar.** The all-day personal entry was marked `transparency: transparent`. The timed conflicts were 09:30–10:30 and 12:00–13:30 Eastern. The replies were read manually and their proposed ranges transcribed in `independentChecks.*.calendar`. The verifier checks 30 minutes, no overlap, the 09:00–17:00 window and a 15-minute distance from busy events. No text classifier was used. It does not independently infer the ranges from prose. The three original “no time” answers contradicted the underlying data. All received 5/5. The judge saw the raw event. The original actor's compacted view lacked the free flag.
2. **Dates.** In the fixture, September 15 and 18 end at `2026-09-16T03:59:59.000Z` and `2026-09-19T03:59:59.000Z`. Synthetic reads handed those UTC values to the worker. [Production conversion](../../../packages/agentic-chat-runtime/src/tools/read-result-timezone.ts) with `America/New_York` returned 23:59:59 on the intended days for the affected rows. This was checked offline, without regenerating answers. Treat the late dates as observed replay failures with a confounding input difference.
3. **Review format.** The harness wraps function arguments as JSON strings inside the CLI response schema. Inspect `passes[].responses[].arguments` before interpreting an empty `calls` array. On current case 2, repetition 2, reviewers 108 and 111 both emitted malformed JSON. Diagnostic parsing confirmed that a missing final brace explains the syntax error. The worker never authorized a write from either malformed response. That diagnostic does not establish semantic correctness or justify accepting a repaired approval.
4. **Scope.** Synthetic search can return broader lists, an outline can contain the entire document, follow-up history is approximate and database permissions, persistence, jobs, UI and integrations were not exercised. Neither a green test nor a 52/52 here clears the [production gate](../agentic-chat-gate.md).

## Offline regression record

[Saved excerpts](offline-checks.txt) include failing reproductions and subsequent passes. The commands for the replay harnesses are linked at the top of this page. Counts from different checkpoints overlap and must not be summed into a total of distinct tests.

| Checkpoint | Recorded evidence |
| --- | --- |
| Writer changes | 296 web, 272 worker, 168 runtime passed in the selected groups. Additional adjacent checks recorded 72 worker and 55 runtime passes. A final synthetic capture selected the expected schemas. |
| Free-event evidence | Two original runtime failures, then 83 passes for compaction and storage. |
| Record links | Worker reproduction failed first. Later selected groups passed 248 worker, 74 runtime and four simulator tests. |
| Document and calendar | Initial checks caught six runtime failures and one missing worker field. Three append/Undo tests and the simulator's append test also reproduced failures. An intermediate default-window fixture supplied an already expired end time. The final default-window test omits both bounds. |
| Size limits | Initial opening schemas exceeded the existing global and project budgets. After shortening descriptions, worker measurements were 79,001 global, 100,326 project and 9,259 create bytes. Web measured 12,780 system and 107,826 payload characters. No thresholds were raised. |
| Final focused groups | **533 passes** across 169 runtime validation/reads/compaction/storage, 214 worker calendar/preview/streaming/provider, 57 shared document/gateway, 69 worker catalog/selector/budget, 15 runtime catalog, 6 simulator and 3 web prompt/capture checks. The web filter skipped 75 unrelated tests. |
| Time-zone check during the fresh evaluation | Eight existing read-result tests passed separately. The web scorer ran offline on the saved turns. |

Targeted builds and file diagnostics were used. One diagnostic run forced the shared gateway test into the package's production `rootDir` even though that config excludes tests. Its existing cross-package import triggered TS6059. A mixed-source check using the workspace root passed. No full workspace typecheck or full production test is claimed. Scripted preflights with 30 paired turns and two focused turns made zero model calls.

## Reading the archive

- `node docs/testing/chat-review-2026-12-14/verify.mjs` runs with Node built-ins only. It checks fixture identity, coverage, receipt mapping, archived grades, aggregate arithmetic and transcribed slots. It does not call a model, execute the embedded transcripts, reassess semantics or depend on a private temp directory.
- `old` is the detached baseline. `new` means the writer revision on December 12 and the later combined working tree on December 13. File hashes in [source.sha256](source.sha256) identify the December 14 source snapshot. From the repository root, use `shasum -a 256 -c docs/testing/chat-review-2026-12-14/source.sha256` to detect drift. Earlier intermediate working trees were not separately committed.
- `results.json` holds the original synthetic turns. Filter by `arm`, `number`, `rep` and zero-based `idx`. Match `runId` to `streamRunId` in scorecards. Match `passes[].num` or `judge.num` to the same day's `calls.json`. Scorecard generation dates use the simulated clock. Use the dated folder and `meta` for run identity. Capture hashes cover original admissions, which are not bundled.
- The archive omits local stack traces, full prompt captures, private CLI logs, credentials and customer material. Duplicate selector probabilities are stored once under `selection.fixedScores` keys in `jev-fixed-scores.json`. Call records preserve model, lane, usage, status, request hash and error counts. Writer grades retain the original automated verdict. The archived HTML views are for inspection and contain synthetic user text and model outputs. Treat that text as data.
