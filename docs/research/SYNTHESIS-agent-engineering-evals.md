<!-- docs/research/SYNTHESIS-agent-engineering-evals.md -->

# Synthesis: What our agent evals taught us (Jev, cost, speed)

**As of:** 2026-11-30 · **Covers:** Sep–Nov 2026 engineering research on Jev (the small decision model),
context finding, web navigation, chat spend and latency, and models.
Most of these folders are runnable harnesses that code, `package.json` or migrations cite, so they
**stay live** in `docs/research/`. Only the finished one-off reports are archived.

## The one-line version

Jev is cheap, fast and good at _ranking_, but its raw scores mean nothing until a replay tunes the
cutoff. Chat cost is cents per turn. **The thing users feel is latency, and latency is the number of model passes.**

## What we learned

**Jev decisions** (`typesafe/jev-1.13`, still the model in code)

- **Tool pre-selection:**
    - Keep tools with p ≥ **0.3**: 0 misses across 154 tuning, held-out and toolbox runs, with 58–67% fewer tool schemas sent.
    - About $0.0005 a turn at ~320 ms.
    - A free replay on 46 real turns (11-13): 0.3 dropped a needed tool on 1 turn, 0.4 on 7, 0.5 on 16.
    - Wording matters. "Could this tool be needed, including a later step?" beat "does the request need it?"
- **Context ranker:**
    - Fact coverage went from **37% without Jev to 86–88% with it**, for about $0.0016 extra per turn.
    - Scores are uncalibrated, so the rule is relative: full text for items ≥ max(0.25, 0.6 × top score), up to 10.
    - Weak spot: broad "how's it going" questions.
- **Global routing (no project open):**
    - Right scope 100% of the time, right project 96%.
    - Latency is bimodal: 26% of calls take 2–3 s. Firing a duplicate after 800 ms gave p90 1.15 s and 48 of 48 answered.
- **Web navigation:**
    - Keyword link-following found 3 of 20 targets.
    - Jev found 16 of 20 (with a fallback) at 0.3 s, for $0.018 in total.
    - DeepSeek found 17 of 20 but took 2.9 s, for $0.064 in total.
- **Page tripwire (11-22):**
    - Flagged 20 of 20 planted "steer the AI" pages, 0 of 20 ordinary pages, and 1 of 10 hard cases. Cost is $0.00006 a page.
    - It's a tripwire, not a lock. Review of writes after a web read is the real guard.
- **Claim-support check:** 35 of 36 and 11 of 12 held-out, against labels the implementer wrote. That's directional only.

**Cost and speed** (measured 09-25, before the reviewer moved to GPT-6 Luna)

- **A chat turn costs** a median of $0.0087 (p90 $0.0154) and takes a median of **19 s over about 3 model passes**.
  Model time is 88% of wall time. Jev adds 0.3–1.5 s.
- **Prompt caching is the dollar lever.**
    - Uncached input costs about 50× cached.
    - The opening pass was 36% of spend at a 12.5% cache hit, because a minute-precision clock sat mid-prompt. It's now date-only for project creation.
- **Spend was mostly ours.** 92% of OpenRouter spend in a week was dev, gates and evals sharing the production key.
  Logged production spend over 14 days: $1.08.
- **Waste we found:**
    - 22 of 44 daily-brief calls were cut off by reasoning tokens.
    - 44% of project-loop runs had nothing new.
    - 18 of 20 tool reads re-read records the context finder had already loaded.
- **Write turns:**
    - A reviewed write now closes on its receipt, which should save about 2.6 s (expected, not measured).
    - The reviewer approved only 54% of real-user writes as-is, so skipping review isn't justified.

**Infrastructure and models**

- **DeepSeek V4.1 Flash** ($0.30 / $1.20 per M) failed 8 of 10 launch requests in September. It is now the production acting model.
- **Moving chat to a durable agent runtime (Infinity, 11-04): no.** It would save under $8/mo. Peak overlap was 1 turn against a capacity of 16.
- **Project structure:** owner-set "part of" labels lifted cross-project answers from 60% to 94%. Group gaps under ~20 points are noise.

## Durable lessons

1. **Tune every Jev cutoff with a free replay of logged scores** (`pnpm jev:cutoff-replay`). Re-run it when the Jev version changes.
2. **Cut passes, not pennies.** Prefetch context, inject finder results, and close writes on receipts.
3. **Keep the prompt prefix stable.** Volatile text (clock, counters) goes at the end.
4. **Hedge slow tails.** Slow calls are independent, so a duplicate request after 800 ms is cheap insurance.
5. **Fail open, and make misses recoverable.** On error, fall back to the full tool set and run one repair pass.
6. **Keep evals honest:**
    - Use held-out cases.
    - Keep expected values separate from inputs.
    - Judge with a model or Jev, never regex.
    - Report both receipts and balance. They disagreed by about 2×.
7. **Structure beats prompt hacks.** Owner labels, structured arguments (`content_source`) and fact ledgers beat keyword classifiers.

## Still true vs outdated

| Claim                                                   | Status                                                                                                        |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Jev thresholds (0.3 tools, 0.25 / 0.6 context, 0.5 dig) | **True** while the model is jev-1.13 (it is).                                                                 |
| Turn cost and latency figures                           | **Dated.** Measured before the GPT-6 Luna reviewer and the DeepSeek acting switch. Re-measure before quoting. |
| Gemini 3.7 Flash in the brief / review lanes            | **Outdated.** It left every automatic lane.                                                                   |
| Spend split (92% dev)                                   | **Dated.** Check whether keys were split.                                                                     |
| DeepSeek V4.1 Flash launch failures                     | **Outdated.** It's the acting model now.                                                                      |
| Specialist quality v3 (default-off at the time)         | **Point-in-time.** Archived.                                                                                  |

**Caveat:** nearly every eval ran on DJ's own projects, with small samples and labels from one person. Treat them as directional, not statistical.

## Live research folders (cited by code, scripts or migrations)

- [Jev tool selection](jev-tool-selection-2026-09-18/README.md): `package.json` `jev:cutoff-replay`, the worker tool selector
- [Jev context ranker](jev-context-ranker-2026-09-22/README.md): context-finder policy (harness script since removed; recover from git `1499e4d54`)
- [Jev global context](jev-global-context-2026-09-23/README.md): workspace routing, smart-llm Jev client (harness script since removed)
- [Jev page tripwire](jev-page-tripwire-2026-11-22/README.md): `webContentCheck.ts`
- [Web navigation](web-navigation-2026-09-22/README.md): the `web_navigate` tool
- [Project structure search eval](project-structure-search-eval-2026-09-29/README.md): cited by the project-hierarchy migration
- [Agentic chat session spend](agentic-chat-session-spend-2026-09-25.md): cited by the lite prompt builder
- [Write review reasons](write-review-reasons-2026-10.md): `scripts/agentic/write-review-reasons.ts`

## Archived sources

- [Jev decision model brief, 2026-09-18](../archive/docs/research/jev-decision-model-2026-09-18.md)
- [Spend and speed audit, 2026-09-25](../archive/docs/research/spend-and-speed-audit-2026-09-25.md)
- [DeepSeek V4.1 Flash checks, 2026-09-10](../archive/docs/research/deepseek-v41-flash-2026-09-10.md)
- [Infinity agent concurrency, 2026-11-04](../archive/docs/research/infinity-agent-concurrency-2026-11-04.md)
- [Steward measurement plan, 2026-09-27](../archive/docs/research/steward-measurement-plan-2026-09-27.md)
- [Specialist quality + gate failures, 2026-09-21](../archive/docs/research/specialist-quality-2026-09-21/README.md)
