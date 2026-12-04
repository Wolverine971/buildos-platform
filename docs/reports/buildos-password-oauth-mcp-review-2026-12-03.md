<!-- docs/reports/buildos-password-oauth-mcp-review-2026-12-03.md -->

# BuildOS password, OAuth, and MCP security review

December 3, 2026. Source review, read-only hosted configuration and database catalog checks, and offline tests with synthetic accounts and projects.

## Password flags and their coverage

The tenth invalid password for one account within a rolling 15 minutes creates a high-severity finding in Admin → Security. It shows the account ID and time. Different IPs contribute to the same count. A continuing burst emits one finding until the count falls below ten. Signing in successfully remains available to the owner. Unconfirmed email, throttling, and provider errors do not contribute.

| Password path                                                                   | When it contributes                                                     |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| BuildOS web login and current-password check                                    | After the password migration and web release                            |
| Mobile app using the hosted BuildOS API                                         | After the same web release and installation of the updated mobile build |
| Older mobile builds, direct Supabase clients, and local HTTP mobile development | After activation of the provider-wide hook on an eligible Supabase plan |

The current Pro configuration uses the BuildOS server to observe the result of a password exchange. Only the server can record it. Unknown email addresses create no counter. PostgreSQL serializes updates per account and retains the latest ten timestamps. The finding preserves the account ID without recording the submitted password or email. The dashboard reads these findings independently of the general event feed.

The upstream token limit is shared with session refreshes. Trusted IP forwarding is disabled, so password exchanges relayed by BuildOS can share a server IP allowance. Account flags provide detection. Individual-IP throttling and bot challenges are separate controls. [Supabase Auth rate limits](https://supabase.com/docs/guides/auth/rate-limits)

For a provider-wide rollout, configure the Password Verification Attempt hook to call `public.hook_password_failure_flag` on a plan that supports it. Once registered, set `private.password_failure_source.use_auth_hook` to true for its singleton row. This makes Supabase authoritative for both web and direct requests. An existing counter carries over. For rollback, switch the source back to false before removing the hook. On Pro leave the switch false. [Hook availability](https://supabase.com/docs/guides/auth/auth-hooks) · [Password verification hook](https://supabase.com/docs/guides/auth/auth-hooks/password-verification-hook)

## OAuth and MCP findings

| Finding                                                                                                                                                            | Change                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A confidential OAuth client could disconnect a grant without proving its identity. Independent database updates could also report success after a partial failure. | Identified clients use the same authentication as token exchange. A database transaction verifies client ownership, revokes the grant and its credentials together, and protects a later reconnection from an old disconnect. Token-only disconnects remain available for public clients. |
| A legacy Google callback accepted loosely validated return paths. Other integration callbacks used different local-path checks.                                    | Gmail and Calendar callbacks now use the shared same-origin validator. The legacy Gmail callback also drops raw OAuth state from error metadata.                                                                                                                                          |
| A malformed consent submission could default to approving access to all standard projects.                                                                         | Base consent now requires an explicit approval action and a recognized project selection. Registered OAuth redirects containing credentials or fragments are refused.                                                                                                                     |
| Authenticating a legacy task-only OpenClaw key could silently add document creation and editing inside its existing projects.                                      | Authentication preserves the stored operation list. Production's retained security events contained zero recorded automatic upgrades.                                                                                                                                                     |
| MCP resource listing had a permissive fallback if its resolved project list was missing.                                                                           | An absent or empty project list produces no resources. Both static keys and OAuth connections normally receive a resolved list.                                                                                                                                                           |

## Project boundaries checked

The gateway derives the user from the authenticated connector. It resolves current membership, explicit connector grants, and the project owner's policy for shared projects. Read and write permissions are calculated separately. For OAuth, requests also check the token audience, lifetime, revocation status, active grant, and caller status. The authorization-code exchange requires S256 PKCE and checks the client, redirect, and resource. Retained consent, token rotation, and refresh reuse have separate regression checks.

The cross-user suite exercised 278 cases against synthetic projects, including another person's private project, a project the connected person owns but excluded, removed membership, and shared projects with different owner permissions. I found no cross-project read or write in the covered paths. The tests run with an in-memory database that returns other people's rows when an application filter is missing. A separate review of the production catalog confirmed RLS on the grants, authorization codes, access tokens, refresh tokens, external callers, and project permissions.

Google login and registration compare the returned state with the browser cookie before exchanging the code. Agent Google and Gmail-read connections consume state tied to the signed-in user. Multi-account Calendar validates the Google identity token and account identity. The legacy Calendar flow uses signed, expiring, user-bound state. Production keeps Google's nonce-check bypass off. The Supabase redirect list includes localhost callbacks and a Libri callback on a Vercel project in the same team.

The legacy Calendar callback fix checks the signature, expiry, and signed-in user, then records the nonce as consumed in the existing Calendar state table before handling success, cancellation, or a missing code. The unique database constraint admits one callback, including for links issued before the web release. In a disposable PostgreSQL database, eight simultaneous claims produced one accepted claim and seven duplicates. New agent grants use separate service-only storage. All populated legacy Calendar token fields in the three hosted connection rows had the expected encrypted format in an aggregate check.

## Release and verification

On December 3, the password migration (`20261203154702`) and OAuth revocation migration (`20261203155031`) were applied to production in that order. Both ledger entries, the RPC permissions, and row-level security on password counters were verified. The project remains on Pro with application-side password reporting. The Calendar nonce fix takes effect with its web release.

Both migrations passed on a disposable PostgreSQL database using the December 2 production schema snapshot. The direct database route was unavailable during refresh. The role probe found no new failures. Twelve concurrent synthetic failure records produced exactly one finding. OAuth database checks covered wrong-client revocation, authenticated and public disconnects, rollback after an injected write failure, and replay after reconnection. The mobile SDK test exercised the password exchange through its normal entry point. The mobile typecheck, test suite, and iOS bundle export passed.
