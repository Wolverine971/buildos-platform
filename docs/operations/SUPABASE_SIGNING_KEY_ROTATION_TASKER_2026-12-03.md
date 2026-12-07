<!-- docs/operations/SUPABASE_SIGNING_KEY_ROTATION_TASKER_2026-12-03.md -->

# Supabase signing-key rotation tasker

Status: production rotated to ES256 on 2026-12-03. See [Result](#result) for verification.
Owner: whoever picks this up (one agent, one sitting)
Cost: free (no model calls, no paid tests)

## TL;DR

Supabase now signs fresh BuildOS login tokens with `ES256`. On ordinary signed-in reads,
`getClaims` verifies these tokens locally once it has the public key. Mutations and sensitive
routes still call Supabase Auth for a live user check. The legacy `HS256` key remains under
**Previously used keys** for older sessions and the legacy API keys.

## Pre-rotation baseline (measured 2026-12-03)

```
node apps/web/scripts/auth-signing-key-check.mjs
token signed with: HS256 (key id /6bgw2IpppuLJx8H)
published public keys: ES256 e81c03ef-fa3a-4b69-aac6-d57c901ed883
sign-in check times (ms): 109, 119, 108, 178
RESULT: checks still call Supabase Auth. Tokens use the old shared-secret key.
```

Before rotation, the estimated Auth round trip from production (Vercel `sfo1`, next to the
database in `us-west-1`) was roughly 10–30 ms.

## What depends on the old key (checked)

- **No code verifies tokens with the old secret.** There's no `jsonwebtoken`, no `jose`, and no
  JWT secret env var in `apps/` or `packages/`.
- **BuildOS's own connector tokens** (`/oauth/token`, used by Claude Code and other MCP
  clients) are opaque `bo_at_…` strings stored in the database, not Supabase JWTs. Unaffected.
- **The legacy API keys** (`PUBLIC_SUPABASE_ANON_KEY`, `PRIVATE_SUPABASE_SERVICE_KEY`, used by
  web, worker and scripts) are JWTs signed with the old secret. They keep working after the
  rotation **as long as the old key is not revoked**. Do not revoke it in this task (see below).
- `apps/web/src/lib/server/chat-share-review.ts` uses the service key string as an HMAC secret.
  That string doesn't change in this task, so it's unaffected. It matters only if someone later
  replaces the legacy API keys.
- Document share links (`/d/<token>`, `apps/web/src/lib/server/document-share.service.ts`) are
  derived from `PRIVATE_DOCUMENT_SHARE_SECRET`, falling back to the service key string when that
  is unset. If the secret they use changes, every document share link already sent stops
  working (the owner's next Share window shows the new link). Set `PRIVATE_DOCUMENT_SHARE_SECRET`
  before replacing the legacy API keys so links survive it.

## Steps

1. Run the check and keep the output:
   `node apps/web/scripts/auth-signing-key-check.mjs` (from the repo root; free).
2. In the Supabase dashboard for project `iwifjtlebphefldmwbkh` (BuildOS), go to
   Project Settings → JWT Keys → **JWT Signing Keys**. Confirm the `ES256` key
   `e81c03ef-fa3a-4b69-aac6-d57c901ed883` is listed as the standby key.
3. **Rotate keys** so the `ES256` key becomes the current key. The old shared-secret key moves to
   "previously used" and still verifies tokens issued before the rotation.
4. Wait a minute, then run the check again. A fresh sign-in should now report `ES256` and
   `RESULT: checks are local`.
5. Smoke-test signing in. Use only the test account (`docs/testing/TEST_ACCOUNTS.md`), never
   DJ's account:
    - Web: sign in at `https://build-os.com/auth/login`, load `/today`, open a project.
    - Google sign-in button: just check it reaches Google's consent screen.
    - An existing session (signed in before the rotation) keeps working: it holds an `HS256`
      token until its next refresh, and the old key still verifies it.
    - Realtime: open agent chat and check the live updates still arrive
      (`packages/agentic-chat-client/src/worker-realtime-runtime.ts`).
6. Ask DJ to open the installed app and the iPhone app once. Both should stay signed in.
7. Record the before/after check output in the "Result" section below and update the
   `HS256` bullet in `docs/testing/AGENT_GOTCHAS.md` (Deploy and environment) to say the rotation
   is done.

## Do not

- **Do not revoke the old (legacy) key.** Revoking it would break the anon and service-role API
  keys that web, the worker and the scripts use, and sign out everyone holding an older token.
  Moving to the new publishable/secret API keys is a separate, bigger project.
- Do not change `PUBLIC_SUPABASE_ANON_KEY` or `PRIVATE_SUPABASE_SERVICE_KEY` anywhere.
- Do not change app code in this task. If something breaks, roll back (below) and report.

## Rollback

While the old key is still "previously used" (not revoked), the dashboard can make it the current
key again. Do that if sign-in, the worker or Realtime misbehaves, then run the check to confirm
`HS256` is back, and report what broke.

## Result

Before rotation, 2026-12-03, using BuildOS Test against production:

```text
token signed with: HS256 (key id /6bgw2IpppuLJx8H)
published public keys: ES256 e81c03ef-fa3a-4b69-aac6-d57c901ed883
sign-in check times (ms): 107, 168, 107, 111  [first one may fetch the keys]
RESULT: checks still call Supabase Auth. Tokens use the old shared-secret key.
```

The BuildOS production dashboard confirmed that `efafabf4-1270-46e1-8afa-29960dde2e15`
was the current HS256 key and `e81c03ef-fa3a-4b69-aac6-d57c901ed883` was the ECC (P-256)
standby key. Supabase Auth accepted the original BuildOS Test token and the same session
loaded `/today` (HTTP 200).

Pre-rotation browser checks passed. BuildOS Test signed in through the production web form,
loaded `/today`, and opened an existing test-account project. The Google button reached
Google’s sign-in screen. With agent chat open, the browser received a disposable preview
over the test account’s private Realtime channel. No model turn was started.

DJ completed the rotation in the production dashboard on 2026-12-03. The dashboard showed
`e81c03ef-fa3a-4b69-aac6-d57c901ed883` as **Current** and the original HS256 key under
**Previously used keys**. A fresh BuildOS Test sign-in produced the following output.

```text
token signed with: ES256 (key id e81c03ef-fa3a-4b69-aac6-d57c901ed883)
published public keys: ES256 e81c03ef-fa3a-4b69-aac6-d57c901ed883
sign-in check times (ms): 26, 0, 0, 0  [first one may fetch the keys]
RESULT: checks are local. The rotation is in effect.
```

Supabase Auth accepted the exact HS256 token held in memory since before rotation. Its
original session cookie also loaded `/today` (HTTP 200).

| Post-rotation check          | Result                                                                                                                                                |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web sign-in                  | BuildOS Test signed in through the production form, loaded `/today`, and opened an existing project.                                                  |
| Google sign-in               | The button reached the Google Accounts sign-in screen. The check stopped before account selection.                                                    |
| Agent chat Realtime          | The open chat received a uniquely tagged preview on the test account’s private channel. The probe used the legacy service-role API key to publish it. |
| Installed app and iPhone app | Awaiting DJ’s confirmation that both opened already signed in.                                                                                        |
