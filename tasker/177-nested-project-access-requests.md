<!-- tasker/177-nested-project-access-requests.md -->

# 177: See a nested project you're not in, and ask to get in

**Status:** BUILT 2026-12-09, migration applied to production, code uncommitted (needs deploy + DJ's try with Matt) · **Opened:** 2026-12-09 · **Pri:** P2 · **From:** the Matt invite walk-through (board: https://claude.ai/artifact/FDnaRzNsDaaDnJKq9vfduy, step 11)

**DJ (2026-12-09):** "If you don't have access to it, you should be able to request permission to see the nested project. You should see that there's a nested project, but he shouldn't be able to get into it. He can request access to the nested project."

## The problem today

The Cadre has a nested project, "The Cadre Content Operations". When DJ invites Matt to The Cadre:

- Matt gets into The Cadre only. Nested projects are shared one by one.
- The Cadre's "Nested projects" tab shows Matt nothing, because the family lookup (`onto_project_family_v1`, `getProjectFamily` in `apps/web/src/lib/services/ontology/project-hierarchy.service.ts`) returns only the sub-projects the viewer can open. He can't tell there is anything there.
- If he follows a link into Content Operations he gets a bare "403 You do not have access to this project" page (`apps/web/src/routes/projects/[id]/+error.svelte`) whose main button is "Switch account". That reads as "you're signed in wrong", which he isn't.

## What users get

1. **Matt sees the nested project exists.** In The Cadre's Nested projects tab, and on the parent's overview wherever children are listed, Content Operations shows as a locked row: its name, a lock, "You're not in this one", and **Ask to join**. Nothing inside it shows: no description, counts, tasks, docs, people or activity.
2. **Ask to join sends DJ a request.** One tap, optional note ("I'd like to help with the YouTube side"). Matt sees "Request sent to DJ. You'll get an email when they answer." The button becomes "Requested" (with Cancel) so he can't send it twice.
3. **DJ gets it where he already answers requests.** In-app notification and email: "Matt Zelawinski asked to join The Cadre Content Operations. He's an editor in The Cadre." Approve as viewer or editor (defaults to Matt's role in the parent), choose his AI access, or decline. Same Requests list as other people requests.
4. **Matt hears back.** Approved: email + notification "You're in The Cadre Content Operations" and the row unlocks. Declined: the row shows "DJ said no for now" with no re-ask for a while.
5. **A direct link to a project he's not in explains itself.** The 403 page says "This is a nested project in The Cadre. You're not in it yet." with **Ask DJ to join** (same request) and "Back to The Cadre". "Switch account" moves to a small secondary link.

## Rules to settle in the build (decide, list for DJ to veto)

- **Who sees a locked child:** only members of the parent (any role). Not people who reached the parent by a public page or a doc share.
- **What a locked row reveals:** the name only. Matt already can't see the child's description; a name like "Hiring: replace Phil" could still leak, so the owner gets a per-child switch "Hide from people who aren't in it" (default: shown). Hidden children stay invisible, as today.
- **Who answers:** the child's owner (usually the same person as the parent's owner). If the child has a different owner, the request goes to that owner.
- **Agents:** an agent working for Matt does not see locked children in tool results, but a refusal on a child id gets `access_needed.next = request_project_access` so it can ask, with Matt's yes, the same way `request_project_access` already works for agent access.
- **Grandchildren:** each level is its own lock. Being let into Content Operations doesn't open anything nested under it.

## Where it plugs in

| Piece                                                                                       | Where                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Family lookup that also returns locked children (id, name, locked: true) for parent members | new migration replacing `onto_project_family_v1` (new function name, keep the old one until callers move), `project-hierarchy.service.ts`                                                                                                  |
| Request storage                                                                             | `public.people_requests` already has `kind` (`rejoin`, `upgrade`) and `project_id`: add a `join_child` kind, one pending request per (from, project)                                                                                       |
| Create / cancel / approve / decline                                                         | follow `request_project_rejoin`-style functions in `supabase/migrations/20261024023325_four_ways_project_join.sql`; `SECURITY DEFINER` functions check `auth.uid()` and parent membership themselves; `GRANT EXECUTE ... TO authenticated` |
| Owner's inbox                                                                               | `apps/web/src/lib/components/people/PeopleRequests.svelte` (existing requests list), notification event `project.access.requested`                                                                                                         |
| Locked row UI                                                                               | `apps/web/src/lib/components/project/ProjectChildrenSection.svelte` and the Nested projects tab in `ProjectWorkspace.svelte`                                                                                                               |
| 403 page                                                                                    | `apps/web/src/routes/projects/[id]/+error.svelte` plus the loader that throws it (needs to say "nested in a project you're in" without leaking more)                                                                                       |
| Agent refusal hint                                                                          | `apps/web/src/lib/server/agent-call/people-tools.service.ts` (`request_project_access`)                                                                                                                                                    |

## Checks before calling it done

- Free two-account run (test account owns parent + child; second test account is in the parent only): locked row shows, request sent, owner approves, row unlocks; decline path; cancel path; a third person not in the parent sees nothing.
- `pnpm db:rehearse` on the migration with `--role-probe` (a non-member must not learn child names).
- Phone width: the locked row and its button fit at 390px.

## Exit

Shipped to production, the two-account run passes on build-os.com, and DJ has tried it with Matt on The Cadre Content Operations.

## Build notes (2026-12-09)

- Migration `supabase/migrations/20261209160000_nested_project_join_requests.sql` (applied and
  recorded): `onto_project_family_v2` (v1 + `locked_children`, `owned_children`; signed-in
  sessions only, so agents never get it), `request_nested_project_join`,
  `cancel_nested_project_join`, `get_nested_project_join_state`, `set_nested_project_hidden`,
  `project_nest_settings`, kind `join_child`, its own pending slot per (person, project), a
  commit-time trigger that closes a waiting join request when the person gets in another way,
  and `list_people_requests` with the parent for join requests. Check:
  `supabase/tests/20261209160000_nested_project_join_requests.check.sql`.
- Approval uses the existing `decide_people_request` (access/rejoin branch); no change there.
- Web: `LockedProjectRow.svelte`, `nested-join.ts`, `/api/onto/projects/[id]/join-request`,
  `/api/onto/projects/[id]/nest-visibility`, the Nested projects tab
  (`DesktopProjectView.svelte`), `ProjectChildrenSection.svelte`, the 403 page, the owner's
  card in `PeopleRequests.svelte`, the join email in `people-emails.ts`.
- Agents: wall `not_in_nested_project` with need `join` in `diagnoseProjectAccess`;
  `request_project_access` takes `need: 'join'`; agents' outgoing list hides the name.
- Nesting is one level deep (a nested project can't hold another), so "grandchildren" don't exist.
- Free two-account run: `node apps/web/scripts/nested-join-e2e.mjs --base <dev url> [--shots dir]`
  (30 checks pass). Board: https://claude.ai/artifact/SXjDeoHaZTCaWRKiDcnSJD
- Left: deploy, DJ tries it with Matt on The Cadre Content Operations, then the run on build-os.com.
