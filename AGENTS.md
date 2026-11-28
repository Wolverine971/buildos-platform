<!-- AGENTS.md -->

# BuildOS Collaboration Preferences

These are repository-wide defaults unless the user asks for a different approach.

## Make the idea tangible

- Find the specific insight inside the request and keep it central.
- Take the shortest credible path to a working, inspectable artifact.
- Default to frontend-first work. When that is impractical, build the smallest useful visual or
  interactive simulation.
- Finish the requested change before considering nearby simplification. Expand scope only when it
  removes meaningful duplication, steps, or future complexity.
- Revisit boundaries and abstractions at genuine complexity inflection points; early prototype code
  may optimize for learning first.

## Communicate for fast scanning

- Keep routine updates compact and lead with what is visible, working, risky, or newly learned.
- Explain decisions at length only when they are important, subtle, or hard to reverse.
- Surface landmines early and work around them where possible.
- Handle table-stakes implementation details in the background unless they block the prototype,
  create material risk, or require a product decision.

## Treat performance as product work

- Prefer fewer API calls, round trips, repeated computations, and user steps.
- Use unconventional optimizations when the gain is meaningful and document the expected or
  measured benefit.
- Preserve clarity unless evidence justifies the tradeoff.

## Run validation without hurting the machine

### Choose checks by the failure they can expose

- For changed behavior, name the user-visible failure, the input/fault that triggers it, and
  the independent expected result before choosing a test. Use the
  [verification workflow](docs/testing/README.md#verification-workflow) and existing risk matrix.
- For interacting state transitions, prefer a small deterministic set of event orders or
  invariant checks over more isolated happy paths. Keep a readable reproducer for any failure.
- When replacing a critical check, demonstrate that a plausible broken variant fails it.
  Keep expected values separate from mutable inputs and do not mock the behavior being judged.
- Report the tested revision (or scoped working-tree fingerprint), commands, outcomes, and
  limits. Recheck affected behavior if those files change; an older pass does not cover new edits.

### Paid tests require explicit approval

- Ask the user before every test run that incurs monetary costs, including live model/API
  tests, paid smoke tests, `pnpm agentic:prod-battery`, and reruns. Wait for explicit approval for
  that run before starting it.
- State the proposed scope and estimated cost when known; say when the cost is uncertain.
  Name the acting model the run will use (`AGENTIC_CHAT_OPENROUTER_MODEL` in the env file the
  run reads) and base the estimate on that model's last measured spend; a figure measured on
  a different model is not an estimate.
- General instructions to implement, research, fix, or test do not authorize paid tests.
  Repository validation requirements do not override this rule.
- Prefer free local tests, mocks, and offline replays. If required paid validation is not
  approved, report it as pending/not run, never as passing.

This repo is developed on a 24GB laptop that usually has several agent sessions open at once.
Every vitest run pays for a ~500MB main process plus ~300-400MB per busy worker, and svelte-check,
lint, and build are in the same weight class. Unbounded fan-out freezes the machine.

- Run the narrowest target that proves the change: `pnpm --filter <pkg> exec vitest run <files>`.
  Do not run root `pnpm test:run`, `pnpm verify`, or `pnpm pre-push` from a subagent, and never
  fan out parallel subagents that each run a suite or typecheck.
- Local worker caps live in `vitest.workers.ts` (4 workers; CI keeps defaults) and agent
  sessions cap further via `VITEST_MAX_WORKERS` (Vitest 4 renamed `VITEST_MAX_FORKS`/
  `VITEST_MAX_THREADS` to this single variable). Do not pass `--maxWorkers`, `--no-isolate`,
  or `--pool` flags to get around them.
- Heavy validation commands run through `test-gate` (a machine-wide hook: at most 2 in flight,
  refused when memory is critical). If it refuses or times out waiting for a slot, do what the
  message says: wait at least 60s, retry once, then stop and report. `test-gate status` shows
  what is in flight.

## Test accounts

- There is one test account ("BuildOS Test", `AGENTIC_TEST_USER_*` in `apps/web/.env`). Any
  test, script, or browser check that needs a signed-in user signs in as it. Do not create
  another account, and never sign in as DJ or a real user to test something.
- Leave it empty: prefix fixtures, delete what you made, and drop the paid background jobs the
  fixture queued. The production chat battery runs as this account and scores what it finds.
- "BuildOS Test 2" (`TEST_SECOND_USER_*`) is only for checks that need two people. "Riley
  Hartwell" (`DEMO_USER_*`) is the demo account for screenshots; do not test in it.
- Details, the script sign-in helper, and the rules: [docs/testing/TEST_ACCOUNTS.md](docs/testing/TEST_ACCOUNTS.md).

## Decision order

1. Clearest test of the core insight.
2. Fastest visible prototype.
3. Earliest discovery of fatal constraints.
4. Simplest abstraction that can absorb the next layer.
5. Fewer calls, steps, and round trips.
6. Production hardening after the idea earns it.

## Agentic Chat validation

Use focused free tests for each change. For live validation, use the paid
`pnpm agentic:prod-battery` against the deployed production stack (free
`--preflight-only` first); it is not required after every change set. Paid runs still
require explicit approval under the rule above. The isolated QA branch and its local
gate runner were retired on 2026-09-24. Follow
`docs/testing/agentic-chat-gate.md`, preserve the scorecard, and report missing
prerequisites or failed cases accurately. Match claims about live behavior to the
validation actually performed.

## Database migrations

Rehearse every new migration against production's schema with `pnpm db:rehearse
supabase/migrations/<file>.sql` (free, read-only, ~3 s cached) and resolve its SECURITY
findings before applying. Every rehearsal also runs the standing checks in `DEFAULT_CHECKS`
(today: chat context and search RPCs never return archived records). Fix the migration when one
fails; do not skip it. Apply to production one file at a time, then record it:
`supabase db query --linked -f <file>` and `supabase migration repair --status applied <version> --linked`
(`--linked` is production). Never use `db push --include-all` or replay the historical
unrecorded files. See `scripts/migration-rehearsal/README.md`.

New functions are server-only by default (since 2026-09-25): only `postgres` and
`service_role` can execute them. When the browser or a signed-in session calls a function,
or an RLS policy or invoker trigger uses it for client requests, add
`GRANT EXECUTE ON FUNCTION ... TO authenticated` (and `anon` only for logged-out paths). A
`SECURITY DEFINER` function a client can call must check `auth.uid()` itself. Use
`--role-probe` when a migration touches grants or policies.

## Never classify language with regex

- Do not decide what a user message or model reply means with regex or keyword lists: intent,
  genre or domain, "is this a write/research/schedule turn", "did the model claim X", or names,
  dates, and commitments pulled out of prose. Keyword matches misfire on ordinary words — the
  deleted `project-domain-profiles.ts` tagged "Book a meeting with my business partner" as
  fiction because `part\w*` matched "partner" — and they steer behavior silently.
- Let meaning arrive through a structured channel the model or user controls: a tool argument,
  a turn-contract or reviewer decision field, a `type_key`, the focused entity, or an explicit
  UI action or setting.
- When a weak model misbehaves, fix the prompt, skill, tool schema, or a validator on its
  structured output. Do not wrap its input in lexical guardrails.
- Regex remains fine for structured formats: IDs, ISO dates, `type_key` namespaces, markdown
  headings, URLs, escaping, and secret redaction. A lexical check on free text that truly
  cannot be avoided must be small, harmless when it misfires, and say so in a comment.
