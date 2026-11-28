<!-- tasker/145-people-layer-launch.md -->

# 145 — People layer launch: ship, check live, tidy up

> **Status 2026-11-25 — KEEP (P2).** Nobody has used sharing since it shipped (prod: 0 people requests ever, 0 new members and 0 access events since 10-24), so the free two-account run (checks 1–9) has never happened; it also covers what's left of closed trackers 140 (agent walls 1, 3–7 + grant page / upgrade card), 141 (member view, grid "+ Add", Clear expired) and 143 (join emails/push + requesting-connection grant after approval). DJ decision still open: the 7 pre-10-23 editors all still have agents on Write. Done since: everything is committed and deployed (6a85acb67); the invitee-email leak is closed by `20261115180000` (applied); people tables are in the generated types.

**Status:** ~~STAGED (DJ commits and pushes)~~ shipped and deployed · **Priority:** P2 (was P1; no users yet) · **Opened:** 2026-10-23 · **Size:** ~half a day of checks  
**Owner:** DJ ships; Claude runs the checks · **Needs from DJ:** commit + push, a second test account, his phone for the QR scan

## What shipped (staged 2026-10-23)

Handles + find + requests (web and MCP), per-person agent setting (Off/Read/Write) and the guest lane, owner-only sharing, onboarding People step + signup handle, invite link + QR + `/join`, invite and request emails, rejoin asks the owner, Share button on the project header, access-audit fixes (START HERE takeover, agent email leaks, lane archive, permission-request bypass, linked-row scoping). Spec: `docs/specs/PEOPLE_LAYER_ARCHITECTURE_2026-10-23.md`. Explainer: https://claude.ai/artifact/JEk3EN2pfLzhc52kpD2kRG

## Database (all APPLIED and recorded in production)

`20261023140000` foundation · `20261023150000` owner-only invites · `20261023180000` onboarding step · `20261023190000` invite links · `20261023200000` rejoin requests.

## Live checks (free, after deploy)

1. [ ] Two accounts: B connects an agent, finds A's @handle, asks; A approves with agents Read; B's agent reads the project and can't write.
2. [ ] A sets B to Editor + agents Write: B's agent adds a task and edits B's own task, is refused on A's task, archive, and START HERE.
3. [ ] Invite link: create, scan the QR on DJ's phone, join from a signed-out phone browser, owner notified.
4. [ ] Rejoin: remove B, B opens the link, A gets the request + email, Deny, B sees the final message.
5. [ ] Emails arrive and read right: invite, request received, approved, rejoin.
6. [ ] Fresh signup with a handle (email and Google): the onboarding People step claims it; invite from onboarding works.
7. [ ] Share button on a project page opens the Share window, owners and members.
8. [ ] Next morning, A's daily brief "While you were away" names B and B's agent with what they changed
       (from closed tracker 142; the section is live and already lists DJ's own agents, checked 2026-11-15).
9. [ ] Sharing hub + Share window as a member (from 141), and an agent upgrade request end to end (from 140).

## Decisions and tidy-up

- [ ] **The 7 editors added before 10-23 have their agents set to Write.** Review in Share → People; set to Read where unsure.
- [ ] Regenerate DB types with `SUPABASE_ACCESS_TOKEN` (they were hand-added).
- [ ] Open item: an owner who sent an @handle invite can read the invitee's email through the raw database API.
- [ ] Open item: no rate limit on find-by-handle (exact match only; low risk).
- [ ] `supabase/tests/20261023190000_project_invite_links.check.sql` still asserts the old removed/left behavior from before rejoin requests; it's correct for that migration alone. Note it if anyone rehearses the two together.

## Exit

All live checks pass and are noted here; the decisions above are made; then delete this tracker.
