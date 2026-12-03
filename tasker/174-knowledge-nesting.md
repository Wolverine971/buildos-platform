<!-- tasker/174-knowledge-nesting.md -->

# 174: File organizations under organizations, and roll the people up

**Status:** BUILT 2026-12-02, not yet committed or deployed. Both database changes are live in production. The code is in the working tree and goes out with the next commit. · **Opened:** 2026-12-02 · **Parent:** 160 (knowledge graph), builds on 166 (find connections)

**DJ (2026-12-02):** "BRC is a part of Recon, and Recon is a part of the Marine Corps." He wants to ask for "all people that are connected to the USMC, and then maybe people that are connected with BRC", and see it as a small map. Merge was the only tool for "these are connected", and Merge erases one of them.

Pages DJ reviewed before the build:

- Assessment: https://claude.ai/artifact/2C9a48tV25XdaEaR1uATUp
- Stress test: https://claude.ai/artifact/CjpSrvKsSkzoPLhwEv8z3y

## What users get

1. **"File under…"** on every organization and place card. Pick the bigger one, done. Undo in the toast.
2. The card shows its path (Marine Corps › Recon) and **one People list** for it and everything filed under it, each person with the reason ("Works here", "Was part of BRC", "Studied at Recon").
3. **"Was part of…"** on person cards, for units, courses, teams and groups. Optional years.
4. The Merge box has a second answer: **"Not the same, but connected? File under …"**. Both entries stay.
5. When saved contacts carry the organization's name ("Recon Malone"), the card offers to link them. Nothing links without a tap.
6. Chat and search: "who do I know connected to the Marine Corps?" returns the same people the card shows. "Who do I know at the Marine Corps?" now also looks inside everything filed under it.
7. **"Show connections"**: a small map of what the entry sits inside, what sits inside it, and the people. Click a box to jump to that card.

Screenshots from the build (test data): `tmp/knowledge-nesting/1-card.jpg`, `2-map.jpg`, `3-file-under.jpg`.

## DJ's calls (2026-12-02)

1. Ambitious version, with the small map in this build. The bigger explorer is a follow-on.
2. The person link reads **"Was part of"**.
3. Approving the plan approved two additive database changes in production.

## Calls made in the build (veto any)

- **"Connected to" means ever, by any tie**: works at (past or present), was part of, studied at.
- **"Who works at X" follows nesting too.** It still means employer and still defaults to current jobs.
- **Two entries where one sits under the other through an entry in between can't be merged.** The app says why and what to do instead. An entry and its direct parent still merge.
- **Merge undo is not in this build.** A real undo has to rewind about ten tables. It belongs with follow-on 1.
- **"Was part of" stays out of the automatic paths**: paid research never writes it, chat saves it only when told to, same-person checks ignore it, LinkedIn import does not write it.
- **A loop is refused by the database**, not only by the screen, so no path (import, chat, merge, script) can create one.

## What was built

| Piece                                                               | Where                                                                                                                                                           |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Was part of" link in the vocabulary                                | `supabase/migrations/20261203020000_knowledge_member_of.sql` (applied)                                                                                          |
| Tree, people roll-up, name matching, loop guard                     | `supabase/migrations/20261203020100_knowledge_org_tree.sql` (applied), `supabase/tests/knowledge_org_tree.check.sql`                                            |
| One shared reader for card, map, chat and search                    | `packages/shared-agent-ops/src/knowledge/org-tree.ts`                                                                                                           |
| People filters follow nesting; new "connected to" filter            | `packages/shared-agent-ops/src/knowledge/connections.ts`                                                                                                        |
| Plain-words loop errors; tidy-up keeps a tree's top                 | `knowledge-store.ts`, `mention-sync.ts`                                                                                                                         |
| Chat: `connected_to` on the people query, counts on an organization | `gateway/op-execution-gateway.knowledge-connections.ts`, `op-execution-gateway.knowledge.ts`, `agentic-chat-runtime/.../definitions/knowledge.ts`               |
| Route the card and map read                                         | `apps/web/src/routes/api/knowledge/entities/[id]/tree/+server.ts`                                                                                               |
| Card, forms, Merge box, map                                         | `KnowledgeEntityCard.svelte`, `KnowledgeAddLink.svelte`, `KnowledgeMergeDialog.svelte`, `KnowledgeNeighborhood.svelte`, `attachments/knowledge-neighborhood.ts` |

No live database function was replaced. Every new read answers "not available" when its function is missing, and the card then looks the way it did before.

## How it was proven (all free)

- Migration rehearsal with the new check plus the three existing knowledge checks: passed, no security findings. Production dry run before each apply.
- `node apps/web/scripts/knowledge-nesting-e2e.mjs --base http://localhost:<port>`: 27 checks through the real routes as the two test accounts (filing, loops refused, the card's answer, "connected to" by name, by another spelling and by id matching the card, merge across a chain refused, parent and child still merge, the other account sees nothing). Passed five runs; leaves the test accounts empty.
- Unit and component tests, one file at a time: shared reader 8, connections 23, store 78, tidy-up 14, guided search 26, gateway 37 + 17, chat catalog 6, worker search 43, route 7, map 13, add-link form 8, Merge box 5.
- Web tool-size cap re-baselined with numbers (79,295 chars global; +197 from this change). Worker caps held.
- Browser look at the real card, map and "File under" form with test data.

**Not run:** a live chat turn ("who do I know connected to …"). It costs money and needs DJ's OK with scope, model and last measured cost.

## Exit gates

- [ ] Committed and deployed (web and worker).
- [ ] DJ files his own tree (list below) and the counts read right: Marine Corps about 37, Recon about 13, BRC 1.
- [ ] One approved live chat turn returns the same people as the card.
- [ ] A week of use with no wrong loop refusal and no missing person reported.

## DJ's five-minute list (his own data; agents never act as DJ)

1. Open Knowledge, Organizations, search "Marine". Merge the five Marine Corps entries into one.
2. On Recon, MARSOC and each regiment: "File under…", pick Marine Corps.
3. On BRC and the two Recon units: "File under…", pick Recon.
4. Open Recon: answer the "saved contacts have Recon in their name" panel.
5. Open Marine Corps, press "Show connections".

## Follow-ons (not built)

1. **Same-as detection and the merge revisit.** A periodic free pass that groups look-alike entries across documents with no model call, then one model call only when a group is big enough to be worth a yes or no. Includes a real merge undo.
   **Researched 2026-12-02 after DJ's first real merges** (page: https://claude.ai/artifact/QPyE4gNzYZhghQVtWkDhiU). Awaiting DJ: lean or ambitious, and OK for one paid test read (3 calls, under 5 cents).
    - His data after the merges: the Marine Corps is still four cards (USMC 11 people with Recon under it, United States Marine Corps 8, Marine Corps 0 people and 12 docs, US Marine Corps). One tidy-up would make one card with 23 people.
    - A free name scan over his 1,145 organizations finds 60 look-alike groups (135 entries) in under a second. About a third are not the same thing (Google and Google Workspace, Marine Corps and Marine Corps Recruiting), so nothing merges on names alone.
    - Scan around one entry (name words, also-known-as, shared docs, shared people, what is filed under it): 63 candidates for Marine Corps, 49 of them only by a shared doc. One line of doc context sorts them; a name rule cannot. About 4,000 tokens, well under a cent on the models the app already uses.
    - Proposed flow, "Tidy up" on a card: free scan, one model read the user presses (answers: same as, file under, rename, not a real entry, not related, restricted to ids on the list), one approval screen, one Undo for the batch.
    - Gaps found in today's code: organization look-alikes show only in Clean up, one pair per key, never on the card; `similar-orgs.ts` only compares how names begin (add: ignore a leading "US" or "United States", match also-known-as names); the merge cannot choose the name and four places pick the survivor four ways (`knowledge-store.ts` merge preview and review list, `cleanup-session.svelte.ts` `mergeSurvivor` prefers the shorter name, `mention-sync.ts`); rename drops the old name instead of saving an alias; `mergeMany` is a loop, not one transaction; `knowledge_merge_history.original` holds the losing entry only, so undo needs a fuller snapshot.
    - Leaks that refill the list: the document reader cuts a name at a closing curly quote (`documentNer.ts` `spansFromTokenLabels`, `documentEntityPlan.ts` `joinSplitNames` and `tidyEntityName`); 211 of his 475 doc-derived organizations are single words ("Battalion", "Reserve").
    - Side finding against the "paid research is started only by the user" rule: chat can call `enrich_knowledge` on its own (only the tool description says not to), and the hourly sort spends model money for users listed in `KNOWLEDGE_SORT_USER_IDS`.
2. **The bigger explorer.** Click a person and see everything tied to them: tasks, documents and projects together with outside entries. Grows out of the "Show connections" map, whose data source is swappable.
3. **Suggested filing.** 132 pairs of DJ's organizations look nested by name alone. A model pass could propose them for one-tap approval. Paid: needs DJ's OK and a measured price first.
4. Small: the People row note truncates on a narrow card when both names are long.
