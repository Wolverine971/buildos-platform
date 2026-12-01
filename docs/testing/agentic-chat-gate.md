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

## Comparing baselines across grader revisions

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
    - Case 10 needs the harness account's own Google Calendar connection in production. Sign in
      at `https://build-os.com/profile?tab=calendar` as the harness account and connect the
      dedicated QA Google account. Either connection kind passes preflight: the single-calendar
      flow, which nearly every production user is on, or the allowlisted multi-calendar flow.
      `prod-battery.json` records which one the run used.
- **Free first:** `pnpm agentic:prod-battery --preflight-only` checks the target, the production
  acting model against `AGENTIC_GATE_ALLOWED_MODELS`, one clean deployed commit on web and
  worker (Vercel deployment SHA = worker `/health` provenance), the harness account, and the
  calendar. It spends nothing and writes nothing.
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
- **Cost:** it is paid. It needs explicit approval per run. `prod-battery.json` reports the
  production model spend (from the harness account's `llm_usage_logs`) and the judge spend
  (the judge key's usage delta).

## Before a paid run

- **Quote the model and its measured cost.** Cost is set by the production acting model (the
  Railway `agentic-chat-worker` env `AGENTIC_CHAT_OPENROUTER_MODEL`, reported by the free
  `--preflight-only`), plus the judge. `assertGateModelAllowed` refuses models outside
  `AGENTIC_GATE_ALLOWED_MODELS` (default DeepSeek V4.1 Flash). Measured on 2026-09-25:
  the full 13 cases × 3 repetitions = **$0.24** real spend (OpenRouter credits delta;
  cases 2 + 10 × 3 = $0.054). The judge uses the same OpenRouter key as production, so older
  reports that listed the key's delta as "judge" (for example "$0.36 = $0.18 model + $0.18
  judge") double-counted the model spend. `prod-battery.json` now reports `productionModelUsd`,
  `judgeUsd` (key delta minus model spend when the key is shared), `judgeKeySharedWithProduction`
  and `totalUsd`.
- **Check OpenRouter credits before and after.** The delta is the real cost. An exhausted
  balance returns HTTP 402 at stream start, which is recorded as a generic
  `provider_stream_error`.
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
