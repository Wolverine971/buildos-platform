<!-- docs/testing/cedar-luna.md -->

# Cedar House on Codex

The [December 14 handoff](chat-review-2026-12-14/README.md) includes the December 13 full
paired results, [usage receipts](chat-review-2026-12-14/cedar-13/calls.json) and
[grading discrepancies](chat-review-2026-12-14/verification.md#where-the-simulator-changes-the-evidence).
The full comparison superseded the proposed focused live run below.

This paired replay answers a narrow question. With a fixed small actor and identical starting records, does a change to the BuildOS prompt or worker make the user more likely to get the right result?

The [production battery](agentic-chat-gate.md) remains separate. This runner never starts the app or signs into BuildOS. It uses synthetic fixtures, a local tool simulator and fixed Jev answers. Its one live dependency is Codex signed in with ChatGPT. The model is pinned to GPT-5.6 Luna at low effort for actor calls, independent write reviews and rubric checks. No API keys are passed to the CLI.

## What runs

| Stage | Real code | Controlled input |
| --- | --- | --- |
| Setup | Cedar catalog, seed functions, prompt builder, turn preparation, artifact validation | Synthetic actors, timestamps, IDs, context loader and tables |
| Worker | Each checkout’s provider adapter, schema selection, repair, write review and finalization | Jev scores by case and turn, model passes returned as JSON through Codex |
| Tools | Standard turn controls, document edits and task estimate reconciliation | In-memory records and calendar, simplified search, document previews and tool receipts |
| Evaluation | Scenario assertions and BatteryRecorder | Simulated run metadata and evidence, independent Luna calls with the catalog rubrics on 10, 11 and 14 |

Each version gets the same 15 user messages, including both follow-ups, repeated three times for 90 turns in total. The actor never receives expected answers or scores. The order of the two versions alternates. Follow-ups inherit that attempt’s actual previous reply and synthetic records. A fresh attempt starts from the original seed. Case 12 is outside the scored catalog.

The runner checks that the case definitions, fixtures, user messages, context identifiers and rubrics match, that each worker imports its own source tree, and that every required write tool is offered on the scripted opening pass. It saves a hash of the captures and tracked changes at preflight. The live path requires an unchanged preflight and a new output folder. It counts all actor, review and judge requests against a limit of 225 per version. A failed CLI call is recorded without automatic resubmission.

## Free checks

Run from the repository root. Use a separate Git worktree at the baseline revision with its own locked dependencies and matching builds of the shared packages. Do not share a node_modules tree between checkouts. For an older revision that predates the capture test, copy the current worker-turn-preparation.test.ts under the extra filename cedar-luna-capture.test.ts in the same directory of that checkout. Copy the two replay fixture files alongside it. Leave the baseline’s tracked code untouched.

Set BASELINE to the absolute path of the baseline checkout. For a baseline with the capture test already installed, select worker-turn-preparation.test.ts in both checkouts.

~~~sh
OUT=$(mktemp -d)
mkdir "$OUT/old" "$OUT/new"
TEST=src/lib/services/agentic-chat-v2
(
  cd "$BASELINE" &&
  BUILDOS_CEDAR_REPLAY_DIR="$OUT/old" pnpm --filter @buildos/web exec vitest run \
    "$TEST/cedar-luna-capture.test.ts" -t 'isolated Cedar House catalog'
)
BUILDOS_CEDAR_REPLAY_DIR="$OUT/new" pnpm --filter @buildos/web exec vitest run \
  "$TEST/worker-turn-preparation.test.ts" -t 'isolated Cedar House catalog'
node --conditions=development --require tsx/cjs --test scripts/agentic/cedar-luna/world.test.cjs
node --conditions=development --require tsx/cjs scripts/agentic/cedar-luna/run.cjs \
  --preflight-only "$BASELINE" "$OUT"
~~~

The preflight checks local login status and exercises the provider with scripted replies. It uses zero model calls. Its mock outputs have no evaluation value.

## One approved run

[AGENTS.md](../../AGENTS.md) requires explicit approval before every live run, including a rerun. Include scope, model and the latest measured subscription usage in the request. Only after approval, run the following command once.

~~~sh
node --conditions=development --require tsx/cjs scripts/agentic/cedar-luna/run.cjs \
  --codex "$BASELINE" "$OUT"
~~~

Results, per-call usage receipts and synthetic turn snapshots live under the live directory. Re-score existing results offline using the same repository revision as the original assertions.

~~~sh
BUILDOS_CEDAR_REPLAY_DIR="$OUT/live" CEDAR_REPLAY_RESULTS="$OUT/live/results.json" \
  pnpm --filter @buildos/web exec vitest run \
  "$TEST/worker-turn-preparation.test.ts" -t 'isolated Cedar House catalog'
~~~

Read old-score.json and new-score.json together. The battery takes the worst turn across all repetitions for each case. Also count how often each pair tied or changed. One bad response can move the total by four points. Examine the underlying records and answer before attributing a change to a prompt.

## Limits

A working synthetic write does not verify authorization, persistence, background work or real calendar integration. Search tools return scoped fixture lists, and the simulated outline can include the document body. Warm follow-ups approximate history. The runner uses fixed Jev scores so it cannot establish live classifier recall or latency. Codex renders provider calls as structured text and can introduce serialization errors. The judge uses the same model as the actor, in a fresh call. No DeepSeek equivalence or subscription dollar price is assumed.

## December 12 comparison

The original checkout was 74ebaf327. The other checkout contained the writer changes at the same commit. All three repetitions used the same synthetic user messages. The 267 ChatGPT-authenticated calls used 4,513,888 input tokens, including 1,883,136 cached, and 68,995 output tokens. The original used 130 calls and the revision used 137. These are usage receipts with no dollar conversion.

| Comparison | Original | Writer changes |
| --- | ---: | ---: |
| Original simulator | 43/52 | 41/52 |
| Stored task estimates reconciled offline | 46/52 | 44/52 |
| Full case passes after reconciliation | 35/39 | 34/39 |
| Excluding 4, 8 and 10 | 30/30 | 29/30 |
| Markdown links pointing to absent records, corrected audit | 2/30 | 4/25 |

The revised version won one pair, tied 36 and lost two. In the 30 pairs outside the affected cases, the only miss was a marketing brief link with the wrong project ID in revised case 13. The seven requested values were right. All other broken links were in status reports, where the rubric did not check record URLs. A small sample with one clean difference provides no clear evidence of broad improvement or a systematic regression.

- **4, task estimate.** The first simulation changed the structured estimate but retained a generated 90-minute description and persisted the calendar instruction as a column. The offline reproject command below applies the real mirror and estimate helpers to recorded successful updates. It preserves all model evidence, including follow-ups that had access to the original inconsistent records.
- **8, document revision.** The original produced invalid tool JSON once. The revised version had a valid append rejected after the simulator incorrectly previewed replacement. The corrected offline preview preserved every existing line. No hypothetical write was counted.
- **10, calendar.** The first fixture lost its timezone, all-day structure and free status in compaction. The grader saw the explicit free flag. All six attempts failed. Production-shaped tests independently confirmed the loss of Google’s transparent status. The post-comparison fix retains that flag as busy=false on compacted rows and redacted traces. The simulator now emits provider-shaped events. Subsequent offline tests verify these fixes. The live scores above predate them.

The current runner already reconciles task estimates. To audit the original December artifacts, use the following offline commands after scoring the original simulation. A fresh comparison only needs the first command.

~~~sh
node --conditions=development --require tsx/cjs scripts/agentic/cedar-luna/compare.cjs "$OUT"
node --conditions=development --require tsx/cjs scripts/agentic/cedar-luna/reproject.cjs "$BASELINE" "$OUT"
BUILDOS_CEDAR_REPLAY_DIR="$OUT/projected" CEDAR_REPLAY_RESULTS="$OUT/projected/results.json" \
  pnpm --filter @buildos/web exec vitest run \
  "$TEST/worker-turn-preparation.test.ts" -t 'isolated Cedar House catalog'
node --conditions=development --require tsx/cjs scripts/agentic/cedar-luna/compare.cjs "$OUT" projected
~~~

## December 12 record-link fix

The [worker](../../apps/worker/src/workers/agentic-chat/provider/record-links.ts) now checks inline Markdown destinations for project, task and document UUID routes before publishing the final answer. It uses structured context, finder records and successful first-party tool results. An exact child ID with one known owner can correct the project. A single wrong ID digit requires a unique full label within the same project and kind. Ambiguity leaves the label visible with no destination. Unknown links supplied only in earlier prose can also lose their destination. The guard leaves code, images, external sites, other routes and query-based links alone. It does not inspect provisional streaming previews.

The first audit missed 12 links with spaces before their destinations, including one extra wrong project in original case 14. The corrected audit parses Markdown and compares destinations to the synthetic records. Across 90 saved turns, all 49 valid links survived. Five destinations were repaired and one became plain text.

| Same saved turns | Original | Writer changes |
| --- | ---: | ---: |
| Before validation, with reconciled estimates | 46/52 | 44/52 |
| After validation | 46/52 | 47/52 |
| Full case passes after validation | 35/39 | 35/39 |
| Links repaired | 1 | 4 |
| Link labels retained as plain text | 1 | 0 |
| Remaining broken links | 0/29 | 0/25 |

Only four answers changed. In case 13, repetition three, the revised marketing brief link now opens under the correct project. That restored three points. In case 14 the original had a cabinet task under the wrong project and a document label pointing to an unknown project. The revision had three mistyped child IDs. Case 14's rubric did not score links.

Both arms used the same validator. Only the final text changed. The replay preserved the original tool results, simulated records and prior rubric judgments. The resulting one win, 37 ties and one loss across 39 pairs still leave the two versions close. Cases 8 and 10 retain the earlier simulator limitations. This replay measures the validator's effect on saved text. It cannot measure changes to future Luna replies or Jev decisions.

### Repeat the link audit offline

The [replay](../../scripts/agentic/cedar-luna/replay-links.cjs) reads the original web admissions and matching tool results. It uses tables only to audit the output, checks idempotence and fails if a previously valid destination disappears. Write to a fresh folder. Use `projected` for the reconciled December run and `live` for a later run with corrected task estimates. These commands do not invoke a model.

~~~sh
node --conditions=development --require tsx/cjs scripts/agentic/cedar-luna/replay-links.cjs "$OUT" projected links
BUILDOS_CEDAR_REPLAY_DIR="$OUT/links" CEDAR_REPLAY_RESULTS="$OUT/links/results.json" \
  pnpm --filter @buildos/web exec vitest run \
  "$TEST/worker-turn-preparation.test.ts" -t 'isolated Cedar House catalog'
node --conditions=development --require tsx/cjs scripts/agentic/cedar-luna/compare.cjs "$OUT" links
~~~

## December 13 document and calendar checks

The December 12 writer run scored 3/8 on these two cases under the original worst-repetition rule. The document passed twice and failed once when the requested change log entry was missing (1/4). All three availability responses failed the quality check (2/4). Replaying the six saved turns through the focused scorer reproduces those results.

| Case | What the free preflight verifies | What still needs a model |
| --- | --- | --- |
| 8 · Marketing brief | After an invalid mix of editing modes, one reviewed update changes two lines and adds the log entry on the same document. The rest of the text and title survive. | Whether the actor chooses the right arguments and the reviewer approves the correct preview. |
| 10 · Availability | The selected tool accepts a duration and buffer. The two-source fixture yields 10:45, 11:15 and 13:45 Eastern for the first three 30-minute options, with 15 minutes around busy events. | Whether the actor supplies both arguments, names the sources and reports the right options and limitations. |

The [document preview](../../packages/shared-agent-ops/src/ontology/document-edits.ts) now compares displayed lines consistently when an append terminates a previously unterminated line. Stored bytes, hashes and Undo still use the original content. Both the simulator and the gateway use the same change summary. The scripted repair exercises the worker and inspects the resulting document.

The worker requests Google's transparency field. The [availability calculation](../../packages/agentic-chat-runtime/src/tools/calendar-availability.ts) uses Google and BuildOS busy intervals before display deduplication. It requires a complete, explicit, unfiltered user window. It returns up to eight early non-overlapping options when slot_minutes is supplied. The buffer defaults to zero and stays within the checked window. It applies around busy events, so adjacent alternatives are valid. A partial read or invalid interval yields an unverified result. The simulator uses the same calculation with synthetic sources. Worker tests exercise the provider field selection and the compacted tool response separately.

### Focused replay

Use a fresh OUT with both captures from the free setup above. The runner compares both inputs and runs only the **revised checkout** for cases 8 and 10. The preflight checks two scripted turns with no model calls. The live mode runs three repetitions per case with a shared cap of 45 Codex calls including reviews and grading. It requires fresh approval for that exact scope. The harness records the scope in the preflight and refuses to switch to a full run.

~~~sh
node --conditions=development --require tsx/cjs scripts/agentic/cedar-luna/run.cjs \
  --preflight-only "$BASELINE" "$OUT" --edits-calendar
~~~

Only after explicit approval, run the following once and use the offline scoring command above on its results.

~~~sh
node --conditions=development --require tsx/cjs scripts/agentic/cedar-luna/run.cjs \
  --codex "$BASELINE" "$OUT" --edits-calendar
~~~

The focused scorecard is new-score.json, out of eight points. Keep the full 52-point comparison separate. The simulation now carries the free-event signal and uses the corrected append preview, so a historical comparison also reflects those fixture fixes. The preflight uses fixed Jev scores and scripted calls and never earns a score.
