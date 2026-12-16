<!-- tasker/README.md -->

# Tasker: Open Work

**Re-audited 2026-11-25** against git, production (read-only), Vercel/Railway deploys and the
agentic-chat worker's `/health`. Web, the queue worker and the agentic-chat worker all run
`6a85acb67`. Libri worker deploy state is unknown. Every "UNCOMMITTED" or "needs deploy" note
inside an older tracker is stale. Today 24 trackers closed (29, 88, 96, 109, 110, 111, 115, 116, 117,
119, 120, 140, 141, 143, 146, 147, 156, 157, 158, 159, 160, 161, 167, 168). Their residuals moved into
38, 103, 124, 145 and 154, or into "Unowned residue" below. The files stay in git history.

This folder is an active-work queue, not a build log. Completed work belongs in feature docs,
verification receipts, commits, and git history. A tracker stays here only while it has at least one
real unfinished build, deployment, verification, experiment, or owner decision.

## Maintenance rule

When a tracker reaches its exit condition:

1. Move any genuine residual into an existing open tracker or a narrowly scoped new one.
2. Update durable feature or operations documentation with the completion evidence.
3. Delete the completed tracker and its README row in the same change.

Do not keep a completed file around as an archive. Do not mark a tracker complete when deployment,
live verification, or a named exit gate is still pending.

## Resolved 2026-11-26

- **OpenRouter credits ran out** (about 2026-11-25 05:00 → 2026-11-26 04:00 UTC). For about 23 hours every AI
  call failed with HTTP 402. DJ added $50 (balance $49.79 after); Jev answered again at once. Low-balance alert added
  2026-11-29 (08a2c4a7c): one email to dj@build-os.com per top-up when the balance is under $2.
- **CI on main is green again** (`335da65ad`, 2026-11-26). Three fixes: the knowledge_list_sources fixture
  name sorted differently under en_US collation, a non-scale font size in `KnowledgeCleanup.svelte`, and
  Libri SQL tests that now accept 23001 (restrict_violation) alongside 23503.

## Running now

| Tracker                                                                                             | What users get / what's left                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [175: Chat fixes from the hierarchy review](175-chat-fixes-from-hierarchy-review.md)                | DONE 12-05. All 6 fixes deployed; the 4 shared Thinking logs moved to DJ's private Workspace; paid live check passed ($0.0113, `apps/web/scripts/chat-context-live.mjs`). Follow-ups: load assignees (176), unlogged change kinds.                                                             |
| [176: The chat's context hierarchy](176-chat-context-hierarchy.md)                                  | OPEN, research first. One way to say where a chat is and what it knows, so one conversation can cover several things and move up, down and sideways. Hand back a page DJ can look at.                                                                                                          |
| [177: See a nested project you're not in, and ask to get in](177-nested-project-access-requests.md) | OPEN, not started. A parent's members see locked nested projects by name with "Ask to join"; the owner approves; the 403 page explains itself. From the Matt invite walk-through.                                                                                                              |
| [178: A long paste stays readable for the whole chat](178-long-paste-saved-for-chat.md)             | BUILT 12-15, uncommitted. "Saved for this chat" line with a label and a Save to project button; later messages see a small card and read the text when they need it. Free checks pass. Table live in production; always on, no switch. Left: deploy, paid checks (writer cases 1, 14, 15, 16). |
| [174: File organizations under organizations](174-knowledge-nesting.md)                             | BUILT 12-02, not committed. "File under…", "Was part of…", one rolled-up People list, "connected to" in chat, small map. Database changes live. Left: deploy, DJ files his Marine Corps tree, one approved live chat turn.                                                                     |
| [170 — Company lookup](170-company-lookup.md)                                                       | LIVE. First run placed 380 of 1,088 companies (142 confirmed, ~95% right; 238 unconfirmed, ~80% right). Fixes are listed in the tracker.                                                                                                                                                       |
| [166 — Find connections](166-find-connections.md)                                                   | Live check passed 11-29 (DJ asked chat "Who do I know in the Baltimore DC area?"). Gaps: MetroStar misplaced; industry known for 84 of 682 employers.                                                                                                                                          |
| [169 — Knowledge: only what matters](169-knowledge-what-matters.md)                                 | Question rewritten 11-29 (a3c87d452); preview $0.0158: your world 435 → 288, just mentioned 44 → 147. `--write` (~$0.016) awaits DJ.                                                                                                                                                           |
| [121 — Five-person return-use test](121-five-person-return-use-test.md)                             | Scheduled for Monday 2026-11-30 (Workspace task). Do the fresh-account dry run first.                                                                                                                                                                                                          |

Knowledge graph is **frozen** after these (DJ, 11-25): 162–165 are parked until someone other than DJ
uses knowledge features.

## Open

| Tracker                                                                                         | Pri | What's left (user-visible thing first)                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------- | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [103 — Privacy: trustworthy data handling](103-privacy-audit-trustworthy-data-handling.md)      | P1  | Deleted users' PostHog profile isn't deleted (the one real deletion, 11-18, recorded `failed`, no retry). Also open: password-reset login CSRF, privacy version bump, DJ env items, paid ZDR check. |
| [76 — Production database security](76-production-database-security-containment.md)             | P2  | Anyone with an invite link still sees the inviter's email (`get_project_invite_preview`, anon). The other 4 guard fixes and the Postgres 15.8 upgrade are still open in prod.                       |
| [20 — Chat security](20-agentic-chat-wave3-security-brief.md)                                   | P2  | Writes after reading email/web/calendar go to review (live). Left: paid seeded-email injection case (DJ OK) and DJ's call on the second-order gaps.                                                 |
| [154 — Project calendars + Gmail cards](154-project-calendars-two-way.md)                       | P2  | "From your email" cards have never appeared: the nightly cron fails because no Gmail account has an agent grant. Calendar two-way has never applied a Google-side edit.                             |
| [145 — People layer launch](145-people-layer-launch.md)                                         | P2  | Nobody has used sharing yet (0 requests, 0 joins). One free two-account run proves it; it now also covers the leftovers of 140, 141 and 143. DJ: the 7 editors with agents on Write.                |
| [38 — Live verification debt](38-live-verification-debt.md)                                     | P2  | The "built, never walked live" list: fresh-account walk (pair with 121), chat calendar writes (0 prod runs since 10-04), phone-width checks, paid reruns moved in from 146/157/159.                 |
| [148 — iPhone app](148-mobile-app.md)                                                           | P2  | Has never run on a real iPhone. Blocked on DJ's Apple Developer + Expo accounts; the account-deletion proof (103) gates App Review.                                                                 |
| [171 — Worker job safety net](171-worker-job-safety-net.md)                                     | P2  | Account export is live. Outbound jobs and the first voice transcription fixes are verified. Other paid reads and worker state machines remain.                                                      |
| [173 — Split the three giant files](173-giant-files-split.md)                                   | P3  | Part 1 underway. Project Review worker first, then 48 and 62. The two modal PRs wait for DJ's click-through before merging.                                                                         |
| [48 — `DocumentModal` decomposition](48-document-modal-decomposition.md)                        | P3  | Woken 11-28 by 173 (Part 2). 5,270 lines; W0–W6 not started.                                                                                                                                        |
| [62 — Agent Chat modal decomposition](62-agent-chat-modal-state-orchestration-decomposition.md) | P3  | Woken 11-28 by 173 (Part 3). 3,695 lines; investigation first.                                                                                                                                      |

## Needs DJ

- **Enable agent access on each Gmail account.** Only calendar has a grant (one row, created 11-16).
  Until then, "From your email" cards fail nightly (154) and chat can't read email.
- **Apple Developer + Expo accounts** and a real-iPhone run (148).
- **A second test account + your phone** for the people-layer run (145). Also decide on the 7 pre-10-23
  editors whose agents are on Write.
- **Supabase dashboard:** leaked-password protection, OTP expiry, Postgres upgrade (76). Env items:
  Railway models, dead non-ZDR keys, OpenRouter logging off, backup window (103).
- **Combine The Cadre in chat** (122). "The Cadre Content Operations" still has 4 members, though you
  wanted Cadre work private. The two events that blocked it have passed.
- **Move one event on a project calendar in Google**, then open AI Inbox → Done for you (154).
- **Approve repairs (prod writes):** merge a real non-DJ user's duplicate people (20 and 15 copies,
  from 167); fix 18 of your people with more than one current employer (from 161); reconcile effect
  `094a68ea` (114).
- **Decide:** keep or delete the dormant project-steward code (from 110); backfill knowledge ops onto
  old MCP connections vs ask users to reconnect (from 160); store email-body words for inbox
  highlighting (from 156); add a "client work" flag so your builder bio stops borrowing Cadre's
  shooting background, and set your builder page links (from 147).
- **Paid runs awaiting OK:** each is listed in its tracker (20, 38, 103, 154, 169).

## Parked

| Tracker                                                                                 | What's parked                                                                  | Wake condition                                                        |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| [162 — Read recent tasks](162-read-recent-unread-tasks.md)                              | Catch-up read done; optional all-time backfill (~$0.06)                        | Someone other than DJ uses knowledge features.                        |
| [163 — YouTube videos](163-youtube-videos.md)                                           | Watch history + transcripts; not started                                       | Same, plus DJ supplies a Takeout file.                                |
| [164 — Find more at scale](164-enrichment-at-scale.md)                                  | Phase 1 live; Phase 2 eval + research loop                                     | Someone other than DJ uses knowledge features.                        |
| [165 — Document name reader](165-document-entities-nlp.md)                              | Live; ~17% of new orgs are junk                                                | Someone other than DJ uses knowledge features.                        |
| [124 — Chat skill routing without regex](124-chat-skill-routing-without-regex.md)       | Regex still picks skills (5 preloads in 30 days); now also holds 115's Phase 2 | DJ picks it up, or a misrouted skill shows up in a real chat.         |
| [122 — Project nesting and merge](122-project-nesting-and-merge-in-chat.md)             | Nest + combine are live; Organize move card never built                        | DJ runs the Cadre combine, or asks for the move card.                 |
| [114 — Large write batches](114-large-batch-cleanup-budget-and-review-deadlock.md)      | ~25-change cleanup batches never proven in prod                                | A large batch fails in a real chat, or DJ OKs the ~$0.06–0.10 replay. |
| [123 — Chat admission backpressure](123-chat-admission-backpressure.md)                 | Nothing built; queue wait p99 0.63 s                                           | A launch or ad push, or turns wait seconds to start.                  |
| [118 — Marketing backlog](118-marketing-backlog.md)                                     | Reactivation drafts + Simon Willison email unsent                              | DJ turns marketing back on.                                           |
| [73 — Libri post-migration safety audit](73-libri-post-migration-safety-audit.md)       | Safety audit                                                                   | Libri's live backend cuts over from Convex.                           |
| [77 — Billing commercial contract](77-billing-commercial-contract-reconciliation.md)    | Contract reconciliation                                                        | DJ decides to charge (Stripe flag is off).                            |
| [46 — Legacy project-generation retirement](46-legacy-project-generation-retirement.md) | Old tables still there (no user payoff)                                        | A schema change the old foreign keys block, or DJ wants them gone.    |

## Unowned residue

No tracker owns these. Pick them up or drop them knowingly.

**Reliability and alerts**

- **`/history` fails soft.** A broken RPC shows users an empty archive instead of an error
  (`apps/web/src/routes/history/+page.server.ts`, re-checked 11-25).
- **Doc-mentions job** failed 29 of 120 runs between 11-19 and 11-22; 0 failures since the fix, but
  only 9 runs since.
- **Answers aren't streamed.** The first words arrive at ~99% of turn time (old 109 proposal).
- **Duplicate creates.** Only byte-identical re-proposals are blocked.
- **P3 hardening (old 102).** The prompt-snapshot RPC holds the turn row `FOR UPDATE`, and finalize
  never retries a transient DB code.
- **Agent-run cost reconciler** is off by default; quotas and a price registry were never built
  (from 29). Fix 4 from 109: synthesis passes still drop tools (`forceToolFreeRequest`); needs a paid
  battery. GPT-6 reviewer replay and the prod key split are DJ calls.

**Security and privacy (low)**

- **Saving a static key in Agent keys rotates its secret.** This breaks the keychain stdio bridge.
- **Nameless actors get named after their email** in `ensure_actor_for_user` and
  `decide_people_request` (0 such users in prod today; from 158). Find-by-handle has no rate limit
  (tracked in 145).
- **Two stale OAuth refresh tokens** from before 10-05 are unrevoked; ~13 "missing authorization
  header" calls since 10-06 can't be traced to a client (from 116).

**Product loose ends**

- **Sharing:** non-owner editors see their agent badge as "Read" while the owner's standing approval
  is on; no Block button on upgrade cards (from 140). No retry if the post-approval agent-connection
  step fails (from 143).
- **Workspace:** project chat can't edit Workspace items; Phase 4 (research saved into the
  Workspace, MCP write-only lane) not built (from 146). "Continue in X" has never felt live (from 157).
- **AI Inbox:** tidy-up questions may offer "Already archived — close the finding" (not
  re-verified); a doc title stored as "Marketing &amp;amp; Email"; no receipts for changes the worker
  applies itself (from 156).
- **Knowledge:** your phone-import card isn't merged into your "you" entry (from 161); rename
  suggestions shouldn't fire inside link text or quoted titles (from 167); tech debt: parallel page
  fetch, unused `value`/`content_hash` columns, split the add-entry modal (from 160).
- **Project pages:** the app shell may fetch `/api/agent-runs` twice per load; the 628 KB
  `GET /api/onto/projects/[id]` is still unslimmed; write the "Data diet" note into
  `docs/archive/docs/specs/PROJECTS_DESKTOP_PLAN_2026-10-01.md` (from 119).
- **Loops:** measure which loop suggestions get accepted (free query); 2 audit-synthesis timeouts of
  12 runs, none since 10-30; 4 untagged "other" LLM rows (from 111).
- **Connector skill pack** (Phase 3 of 115): interview DJ first.
- **Builder pages:** real-phone check; optional `BUILDER_STATS_SECRET` (falls back to the service key).

**Config and dormant code**

- **Root `vercel.json` is dead config.** Vercel reads `apps/web/vercel.json`. Reactivation,
  trial-reminder, dunning and billing-ops crons exist only in the root file and have never run.
  Reactivation: re-pick the May 7 cohort before turning it on.
- **`llms.txt`:** 2 dead blog links (`/blogs/buildos-vs-chatgpt-context-that-compounds` and
  `/blogs/buildos-vs-notion-adhd-minds` are missing the `case-studies/` category), and it says
  "$20/month" while billing is off.
- **Dormant code to delete or revive:** freshness radar (off since 11-14; ~5 tables plus the
  worker's `freshness-radar/`). Its turn trigger reads `chat_turn_workflow_runs`, so redefine it
  before Project Review's tables ever go (from 88). Unused `reconcileStartHereAuthoredSections` in
  `packages/shared-agent-ops/src/ontology/start-here.ts` (from 96). Caller-less `/api/search` and
  `/api/search/more`. The Gmail relevance retention cron (old 36).
- **Stale references:** `PRIVATE_DEEP_RESEARCH_ENABLED` in `.env.example` files and a `utility.ts`
  comment; mark the `DEEP_RESEARCH_*` docs point-in-time (deep research was deleted 10-19). (The chat
  workflow pilot acceptance doc was archived 2026-11-30.)
- **Public-content hygiene (old 79).** Blog TODO comment blocks and "Start your free trial" CTAs in 4
  posts; some prototype routes are still public.
