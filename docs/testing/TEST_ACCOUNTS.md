<!-- docs/testing/TEST_ACCOUNTS.md -->

# Test accounts

- **Last updated:** 2026-11-25
- **Status:** Active
- **Scope:** Which account to sign in as for any test, check, or script that needs a real signed-in user

There is **one test account**. If a test, a script, or a browser check needs a signed-in user,
it signs in as that account. Do not create another account, and never sign in as DJ or a real
user to test something.

| Account             | Shows in the app as | Sign-in (production)              | Login kept in                           | Use it for                                                              |
| ------------------- | ------------------- | --------------------------------- | --------------------------------------- | ----------------------------------------------------------------------- |
| **Test account**    | BuildOS Test        | `agentic-e2e-harness@example.com` | `AGENTIC_TEST_USER_EMAIL` / `_PASSWORD` | Everything: chat battery, live tests, scripts, signed-in browser checks |
| Second test account | BuildOS Test 2      | `buildos-test-2@example.com`      | `TEST_SECOND_USER_EMAIL` / `_PASSWORD`  | Only checks that need two people: sharing, invites, permissions         |
| Demo account        | Riley Hartwell      | `demo-author@build-os.com`        | `DEMO_USER_EMAIL` / `_PASSWORD`         | Screenshots and demos. Not for tests                                    |

Passwords live only in ignored env files: `apps/web/.env` has all three; the chat gate reads the
test account from `.env.agentic-gate.local` and `.env.agentic-prod-battery.local`. The setting
is named `AGENTIC_TEST_USER_*` because the chat harness created the account first. It is the
test account for everything, not only chat.

## Rules

1. **Use the test account.** New work that needs a signed-in user reads `AGENTIC_TEST_USER_*`.
   A new standing account needs DJ's approval first.
2. **Leave it empty.** The production chat battery runs as this account and scores what the
   model does with what it finds there, so leftover projects, people, or documents change
   results. Give fixtures a recognisable prefix (`AE2E ·`, `LSH ·`), delete what you made when
   the run ends, and sweep your own prefix at the start of a run in case an earlier one crashed.
   Its standing contents are one Workspace project and its own person card. The battery resets
   the Workspace itself.
3. **Drop the background work your fixture queues.** Inserting tasks or documents queues paid
   model work for the account. A throwaway fixture does not need it:
   `dropQueuedJobs` in the script helper, `cancelSeedJobs` in the layout-shift fixture.
4. **Test addresses end in `@example.com`.** That domain can never receive mail, so a test
   account cannot land email in a real inbox. It is also how the app recognises a test account:
   the admin failed-jobs page hides its jobs, the production battery refuses any address that is
   not `agentic-e2e-…@example.com`, and the script helper refuses to sign in as anything else.
5. **Do not disconnect its Google Calendar.** Battery case 10 needs the calendar connection
   described in [the chat gate guide](./agentic-chat-gate.md).
6. **The second account is not a spare.** It exists because sharing cannot be checked with one
   person. A check that needs one user uses the test account.

## How to sign in

- **A script against a running web server:**
  [`apps/web/scripts/lib/test-accounts.mjs`](../../apps/web/scripts/lib/test-accounts.mjs).
  `signInTestAccount({ which: 'main', base, env, admin })` returns the user id, actor id,
  session cookie, and a JSON `call` helper. Pass `which: 'second'` for the other person.
  [`knowledge-sharing-e2e.mjs`](../../apps/web/scripts/knowledge-sharing-e2e.mjs) uses both.
- **A live Vitest or Playwright test:** the chat harness helpers in
  [`apps/web/src/lib/tests/agentic-e2e/harness/`](../../apps/web/src/lib/tests/agentic-e2e/README.md)
  (`auth.ts` signs in, `test-user.ts` makes sure the profile row and actor exist). The
  [layout-shift test](../../apps/web/src/lib/tests/layout-shift/README.md) is a small example
  outside chat.
- **By hand in a browser:** sign in at `/auth/login` with the values from `apps/web/.env`.

## Demo account (Riley Hartwell)

Riley is a made-up novelist whose account is meant to look lived-in. It holds:

- **Fading Crown**, the example novel project used for homepage screenshots. Refresh it with
  `pnpm exec tsx scripts/seed-demo-account.ts --reset` from `apps/web`.
- **Driftline Supply Co.**, the fixture for the search-quality checks in
  `apps/web/scripts/agentic-e2e/semantic/`. It lives here and not in the test account because
  the test account has to stay empty (rule 2).

Do not run tests, throwaway chats, or experiments in this account. Anything left behind shows
up in the next screenshot.

## History

- **2026-11-25:** Three test accounts became one. "KG Owner" was deleted and its checks now run
  as the test account. "KG Collaborator" became the second test account and moved off a
  personal Gmail address, which had been receiving the app's emails on every run. The test
  account's display name changed from `agentic-e2e-harness` to BuildOS Test.
