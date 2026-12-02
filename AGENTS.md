<!-- AGENTS.md -->
<!-- AGENTS.md — read by Claude Code (via CLAUDE.md) and Codex. Keep it to what an agent cannot
learn from the code. Add a line only after an agent gets the same thing wrong twice. -->

# BuildOS Agent Rules

## Working with DJ

- Complex or ambiguous request → ask a few clarifying questions first (lead with "what are you
  envisioning?"). Clear request → use judgment and build.
- Make it visual. For anything non-trivial, show a prototype, artifact, or diagram instead of
  prose; frontend-first. DJ will not read long text unless it matters.

## Validation (shared 24 GB laptop, several sessions at once)

- Run the narrowest check: `pnpm --filter <pkg> exec vitest run <files>`. Never run root
  `pnpm test:run` / `verify` / `pre-push` from a subagent, never fan out subagents that each run a
  suite or typecheck, and never pass `--maxWorkers`, `--pool`, or `--no-isolate`. The `test-gate`
  hook limits heavy runs; follow its message when it makes you wait.
- Pick tests by the user-visible failure they catch:
  [verification workflow](docs/testing/README.md#verification-workflow).
- Local dev reads and writes production. Before debugging a weird failure, applying a migration,
  changing dependencies, or checking the app in a browser, read
  [AGENT_GOTCHAS.md](docs/testing/AGENT_GOTCHAS.md); add to it when you hit a new trap.

## Paid tests need explicit approval, every run

- Includes live model/API tests, paid smoke tests, `pnpm agentic:prod-battery`, and reruns. A
  request to implement, fix, or test is not approval.
- When asking, state the scope, the acting model (`AGENTIC_CHAT_OPENROUTER_MODEL` in the env file
  the run reads), and a cost based on that model's last measured spend.
- Unapproved paid validation is reported as "not run", never "passing". Agentic chat live checks:
  [agentic-chat-gate.md](docs/testing/agentic-chat-gate.md) (`--preflight-only` first; free).

## Test accounts

- Sign in only as "BuildOS Test" (`AGENTIC_TEST_USER_*` in `apps/web/.env`) and leave it empty.
  "BuildOS Test 2" only for two-person checks. Never test as DJ, a real user, or the demo account.
  Details: [TEST_ACCOUNTS.md](docs/testing/TEST_ACCOUNTS.md).

## Database migrations

- Rehearse every new migration: `pnpm db:rehearse supabase/migrations/<file>.sql` (free) and fix
  its SECURITY findings and failed standing checks.
- Never edit an existing migration file (CI ledger check fails it); add a new one.
- Apply to production one file at a time: `supabase db query --linked -f <file>`, then
  `supabase migration repair --status applied <version> --linked`. Never `supabase db push`.
  See `scripts/migration-rehearsal/README.md`.
- New functions are server-only by default. When a browser session, RLS policy, or invoker
  trigger calls one, `GRANT EXECUTE ... TO authenticated` (`anon` only for logged-out paths). A
  client-callable `SECURITY DEFINER` function checks `auth.uid()` itself. Use `--role-probe`
  when touching grants or policies.

## Never classify language with regex

- Don't decide what a user message or model reply means with regex or keyword lists (intent,
  domain, "did the model claim X", names/dates pulled from prose). A deleted classifier tagged
  "Book a meeting with my business partner" as fiction because `part\w*` matched "partner".
- Meaning arrives through a structured channel: a tool argument, a turn-contract or reviewer
  field, a `type_key`, the focused entity, or a UI action. When a weak model misbehaves, fix the
  prompt, tool schema, or a validator on its structured output.
- Regex is fine for structured formats: IDs, ISO dates, `type_key` namespaces, URLs, escaping,
  secret redaction.
