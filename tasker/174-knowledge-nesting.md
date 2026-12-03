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
   **Researched 2026-12-02 after DJ's first real merges** (page: https://claude.ai/artifact/QPyE4gNzYZhghQVtWkDhiU). Paid test run 2026-12-02 with DJ's OK (result below). Awaiting DJ: lean or ambitious, and OK for a second paid test on families that are not famous.
    - His data after the merges: the Marine Corps is still four cards (USMC 11 people with Recon under it, United States Marine Corps 8, Marine Corps 0 people and 12 docs, US Marine Corps). One tidy-up would make one card with 23 people.
    - A free name scan over his 1,145 organizations finds 60 look-alike groups (135 entries) in under a second. About a third are not the same thing (Google and Google Workspace, Marine Corps and Marine Corps Recruiting), so nothing merges on names alone.
    - Scan around one entry (name words, also-known-as, shared docs, shared people, what is filed under it): 63 candidates for Marine Corps, 49 of them only by a shared doc. One line of doc context sorts them; a name rule cannot. About 4,000 tokens, well under a cent on the models the app already uses.
    - Proposed flow, "Tidy up" on a card: free scan, one model read the user presses (answers: same as, file under, rename, not a real entry, not related, restricted to ids on the list), one approval screen, one Undo for the batch.
    - Gaps found in today's code: organization look-alikes show only in Clean up, one pair per key, never on the card; `similar-orgs.ts` only compares how names begin (add: ignore a leading "US" or "United States", match also-known-as names); the merge cannot choose the name and four places pick the survivor four ways (`knowledge-store.ts` merge preview and review list, `cleanup-session.svelte.ts` `mergeSurvivor` prefers the shorter name, `mention-sync.ts`); rename drops the old name instead of saving an alias; `mergeMany` is a loop, not one transaction; `knowledge_merge_history.original` holds the losing entry only, so undo needs a fuller snapshot.
    - Leaks that refill the list: the document reader cuts a name at a closing curly quote (`documentNer.ts` `spansFromTokenLabels`, `documentEntityPlan.ts` `joinSplitNames` and `tidyEntityName`); 211 of his 475 doc-derived organizations are single words ("Battalion", "Reserve").
    - Side finding against the "paid research is started only by the user" rule: chat can call `enrich_knowledge` on its own (only the tool description says not to), and the hourly sort spends model money for users listed in `KNOWLEDGE_SORT_USER_IDS`.
    - **Paid test, 2026-12-02 (DJ approved; 3 calls, $0.0035 total).** `apps/worker/scripts/knowledge-tidy-try.ts --entity <id>` (dry run is free; `--run` and `--strong` are paid and need DJ's OK each time; saved answers in `tmp/knowledge-tidy/` are never paid for twice). Seed: the single card "USMC". Through the worker's own model service, `fast` profile (`deepseek/deepseek-v4-flash`, reasoning off):
        - Read 1, names only (all 1,145 organization names, 7,929 tokens in, $0.0011, 2 s): picked Marine Corps, United States Marine Corps and US Marine Corps as the same, plus Recruiting, Marine For Life, MARSOC and Fire Support Battalion as parts.
        - A second free pass around the entries read 1 called "same" took the candidates from 32 to 65. This is needed: "USMC" has 5 records, "Marine Corps" has 12, and the family hangs off the second.
        - Read 2, sort with one context line each (4,321 in, 2,965 out, $0.0009, 18 s): 65 of 65 matched the hand-sorted key, 0 wrong merges, 0 wrong filings, a two-level tree (Recon's units under Recon, STA Platoon under 7th Marines).
        - Read 3, same prompt on `powerful` (`openai/gpt-6-luna`, $0.0015): 63 of 65, flatter tree, filed "Reserve" as a unit. Not better. Use the fast model.
        - Weak spots: neither model proposed a rename (the "only when certain" wording held them back); "sure" was 0.9 on nearly everything, so it cannot drive what is pre-ticked; reasons given for unrelated entries are often made up ("Cadre: podcast"), so never show those; entries neither net reaches are never judged; the sort took 18 s.
        - Not tested: families the model has never heard of (his clients), people, a second run for variance, a prompt that produces renames.
    - **Second paid test, 2026-12-02 (DJ approved; 8 calls, $0.0059).** Non-famous families through the same script, hand-sorted keys written before each sort:
        - The Cadre (hub, 118 candidates capped to 90): 90 of 90, 0 wrong merges. Magnum: 31 of 32 (called Magnum Wealth Management a part, a judgment call, no wrong merge). LA Industrial: 27 of 27.
        - Marine family re-run with the final wording: 65 of 65 again (stable across runs).
        - Renames: asking inside the sort gives nothing useful. A names-only read expanded SOI, EOTG, BRC and MARSOC correctly and MCSCG wrongly, and renamed entries that were fine. So rename suggestions ship unticked and marked as a guess.
        - Hide: on the hub family the first wording called Instagram and LinkedIn "not an organization". Wording tightened (not re-tested on the hub). Hide suggestions ship unticked.
        - The model never picks a better card name than the entry's own, so the default name is a code rule (the name used in the most records).
        - The free net's name-word match pulls noise through common words ("Management", "Services"). Use a stop list plus rarity.
    - **Build, started 2026-12-02 (DJ: "do the ambitious version"). Organizations only in v1; people need their own test first.**
        1. Database (one additive migration `20261203090000_knowledge_merge_undo.sql`, check `supabase/tests/knowledge_merge_undo.check.sql`): tables `knowledge_tidy_batches` and `knowledge_merge_undo`, functions `knowledge_merge_entities_undoable` (wraps the live merge, records a before image and what the merge created) and `knowledge_undo_merge`. The live merge function is not replaced. Every caller falls back to the plain merge with no undo where the migration is missing.
        2. `packages/shared-agent-ops/src/knowledge/tidy.ts` (pure): free net, the three prompts, answer validators (answers may only point at numbers on the list; one-family rule), proposal builder, default-name rule. `tidy-store.ts`: read the graph, apply a batch (merges, then names, filing, renames, hides), undo a batch.
        3. Web: `apps/web/src/lib/server/knowledge/tidy.server.ts` (the three model reads on the `fast` profile, one capped attempt each, a daily cap per user), routes `POST /api/knowledge/entities/[id]/tidy`, `POST /api/knowledge/tidy/apply`, `POST /api/knowledge/tidy/[batch]/undo`.
        4. UI: `KnowledgeTidyDialog.svelte` (price, progress, the approval screen from the mock, Apply, toast with Undo), "Tidy up…" on organization cards, a look-alike groups strip on /knowledge (computed live with `groupSimilarOrgs`, no nightly job needed).
        5. Smaller fixes: look-alike rule for a leading "US" or "United States" and plurals; Clean up keeps the fuller name on a tie; rename keeps the old name as an alias; Merge dialog name picker; document reader no longer cuts a name at a quoted nickname.
        6. Proof: unit tests per module, a free e2e for apply and undo with a hand-built proposal (no model call), one browser look. A live press of the button is paid and needs DJ's OK.
    - **Built 2026-12-03, not committed. The database change is applied to production (DJ approved 2026-12-03: rollback dry run, apply, ledger repaired, types regenerated).**
        - What users get: "Tidy up…" on every organization card they own, and a "look-alike groups" strip on /knowledge (free count, each chip opens the tidy-up). Press Start (price and runs left shown first), wait about 20 seconds, approve one screen (merge with a name picker, filings with the line from their records, name guesses and hides unticked, a live "after" tree), one toast with Undo. Also: the Merge box has a name picker; renaming keeps the old name as "also known as"; Clean up keeps the fuller name; "Marine Corps" and "US Marine Corps" now show as look-alikes; a nickname in quotes no longer breaks a name.
        - Calls made (veto any): organizations only; 30 tidy-ups a day per person (about 6 cents at most); merges are ticked by default and applied by the one Apply press; name guesses and hides start unticked; a filing or merge between two candidates that does not lead back to the entry is left for its own tidy-up; every rename now leaves an "also known as" (a fixed typo too); no nightly job, the look-alike count is computed live.
        - Files: `supabase/migrations/20261203090000_knowledge_merge_undo.sql` + `supabase/tests/knowledge_merge_undo.check.sql`; `packages/shared-agent-ops/src/knowledge/tidy.ts`, `tidy-store.ts`, `similar-orgs.ts`, `knowledge-store.ts` (`updateEntity`); `apps/web/src/lib/server/knowledge/tidy.server.ts`; routes `api/knowledge/entities/[id]/tidy`, `api/knowledge/tidy/{apply,[batch]/undo,groups}`, `api/knowledge/merge` (`name`); `KnowledgeTidyDialog.svelte`, `tidy-plan.ts`, `KnowledgeEntityCard.svelte`, `KnowledgeMergeDialog.svelte`, `routes/knowledge/+page.svelte`; worker `documentEntityPlan.ts`, `documentMentionsWorker.ts`; scripts `apps/worker/scripts/knowledge-tidy-try.ts`, `apps/web/scripts/knowledge-tidy-e2e.mjs`.
        - Proof (all free): migration rehearsal passed with its own check, the three older knowledge checks and the role probe (the check also caught 21 deliberate breaks); unit tests tidy 24, tidy-store 8, similar-orgs 24, store 83, tidy-plan 30, dialog 11, merge dialog 8, clean-up session 13, document reader 28; route tests 21; web check 0 errors, worker and shared typechecks clean; `node apps/web/scripts/knowledge-tidy-e2e.mjs`: 18 of 18 as the test accounts, three runs (apply, loop refused, stale screen refused, other account refused, Undo puts every entry, name, link and "also known as" back exactly, second Undo refused); the saved real model answers replayed through the product code give the hand-sorted proposal; one browser look at the real dialog with that proposal (`tmp/knowledge-nesting/4-tidy-review.jpg`, `5-tidy-names-and-hides.jpg`).
        - Not run: a real press of the button in the app (paid, a fraction of a cent, needs DJ's OK); nothing else.
        - Exit gates: [x] migration dry run, apply, ledger repair, `pnpm gen:types`; [x] e2e 18 of 18; [ ] committed and deployed; [ ] DJ tidies the Marine Corps family and the counts read right; [ ] people get their own test before Tidy up is offered on a person.
    - **Live steps on the wait screen (2026-12-03, DJ asked to see what is happening, like the working block in chat).** The run now reports each step as it happens (`TidyProgress` in `tidy.ts`, streamed as server-sent events by `POST /api/knowledge/entities/[id]/tidy?stream=1`, read by `knowledgeApi.tidyLive`), and the dialog shows a timeline: looked through N organizations (free), AI read the names (with the picks), looked again around the other names (free), AI is sorting N candidates (names light up in turn), names check. The finished trail stays on the review behind "How this was found". Files: `tidy-progress.ts`, `KnowledgeTidyDialog.svelte`. Tests: tidy 25, route 16, stream reader 4, rows 16, dialog 13. Browser look with the real Marine run replayed: `tmp/knowledge-nesting/6-tidy-live-steps.jpg`. Not run: the stream against the real model and through Vercel (the first real press will show it).
2. **The bigger explorer.** Click a person and see everything tied to them: tasks, documents and projects together with outside entries. Grows out of the "Show connections" map, whose data source is swappable. **Prototype 2026-12-03:** a clickable local page built from DJ's real data (not published, it holds contacts' names): `tmp/knowledge-nesting/explorer/index.html`. Anything can sit in the middle (person, organization, place, project, task, document); the left side is people and organizations, the right side is the work grouped by project; search, Back, show and hide kinds, "+N more". Findings: the data already exists for all of it except people named together, which needs one new read; a hub person shows 100+ organizations "in the same work", so that group needs a cap or a stricter rule; calendar events and email cannot be shown (nothing links them to people). DJ picked ambitious (2026-12-03).
    - **Built 2026-12-03, not committed, no database change.** The explorer is its own page: `/knowledge/explore` (`?e=<entry id>`, `?project=`, `?task=`, `?doc=`; with nothing, your own entry). One thing in the middle, people and organizations on the left, the work grouped by project on the right; every box is a link that becomes the middle, so Back, Forward and copy-link work. Search (free list read), a trail of where you came from, show and hide per kind, "+N more", a list form on phones and narrow windows, an "Open card / project / task / document" link on the middle. Ways in: "See everything tied to {name}" under the small "Show connections" map on a card, and an "Explorer" link in the Knowledge page header.
        - Rules that differ from the prototype: "Organizations in the same work" needs at least 2 shared tasks or documents (113 became 18 for the busiest person); your own entry leads "People you know" with the ones named in your work (the total still counts everyone) and adds "Organizations in your work" and "Projects that name people"; at most 40 per group are sent, then "Showing 40 of N. Search to find someone."
        - Files: `apps/web/src/lib/components/knowledge/explore-types.ts` (the contract), `apps/web/src/lib/server/knowledge/explore.server.ts` (`loadExplore`, every knowledge read filtered by owner, bounded reads, about 12 reads and under a second for a busy person), `apps/web/src/routes/knowledge/explore/+page.server.ts` and `+page.svelte`, `KnowledgeExplorer.svelte`, `explore-layout.ts`, `src/lib/attachments/element-width.ts`; small edits in `KnowledgeEntityCard.svelte` and `routes/knowledge/+page.svelte`; scripts `apps/web/scripts/knowledge-explore-e2e.mjs` (free, test accounts) and `knowledge-explore-try.ts` (free, read-only, one real id).
        - Proof (all free): server read 61 tests, page load 11, layout 23, component and page shell 31; web check 0 errors; e2e 27 of 27 as the test accounts (person, organization, project, task, document and own entry in the middle; another account gets "missing" for all of them; signed out goes to sign-in), accounts left empty; the read-only script on real data agrees with the prototype; browser look at the real component with four real answers (`tmp/knowledge-nesting/9-explorer-you.jpg` to `12-explorer-phone-list.jpg`).
        - Not seen: the page signed in on the live site (agents cannot sign in in a browser), so click-through between middles, the trail and search were proven by tests and the e2e, not by eye. Calendar events, email, chats and goals are not shown (nothing links the first two to people; the last two were left out on purpose).
        - Exit gates: [ ] committed and deployed; [ ] DJ clicks through his own data and says what feels wrong; [ ] decide whether "Show connections" should go straight to the explorer.
3. **Suggested filing.** 132 pairs of DJ's organizations look nested by name alone. A model pass could propose them for one-tap approval. Paid: needs DJ's OK and a measured price first.
4. Small: the People row note truncates on a narrow card when both names are long.

## 2026-12-03: courses and the wrong-kind question

- **Built (uncommitted), DJ's call:** course and class entries are filed under their organization like BRC under Recon (no new kind). The sort and name reads say "course, class"; an entry whose saved lines only repeat its name is shown to the AI with the task or document it came from and its project (free read, `readTidyRecordInfo`, user-scoped); a one-word part not filed anywhere gets a clearer-name question ("Apex Foundations"), unticked as before; every Hide row has "File under {entry} instead"; the start screen says "{name} is saved as an organization" and lists what it looks for. Free dry run on The Cadre: Advanced and Performance now read "Task in The Cadre: Shoot footage for every course page (Foundation, Advanced, Performance)". Paid proof run on The Cadre not run (needs DJ's OK, about $0.002).
- **Wrong kind (Holland was really Steve Holland), checked, not built.** DJ's rule: no expensive scans, never ask "is this a person?" about clear organizations. A free name rule tested on his data (1,142 organizations, 1,561 people): name match alone gave 33 pairs, mostly noise (contacts named "Recon Bresnan", "Suicide C ..."). Name match plus being named in the same task or document, or an organization carrying a saved person's exact full name (two or more words), gave 4: Jordan Peterson, Griffin Davis, Nathan Krasney, Logan (Logan Valcarce, 3 shared records); all look like people. Left alone correctly: Recon, MARSOC, Claude, Louis. No model call.
- **Wrong kind: BUILT (uncommitted), DJ said go.** Rules in `packages/shared-agent-ops/src/knowledge/wrong-kind.ts` (one name index, plus links read only for the entries a name rule pairs up; a word that starts 3+ people's names is a label like "Recon" and never a first name), reader `apps/web/src/lib/server/knowledge/wrong-kind.server.ts`. Shown in two places: the Tidy up start screen (GET `/api/knowledge/entities/:id/tidy` returns `wrong_kind`, that one organization only) and a "Saved as the wrong kind?" list in the Knowledge page's Tidy up panel (`/api/knowledge/tidy/groups` returns `wrong_kind`, counted in the panel badge). Answers: "Make it a person and merge into X" (kind change, then the plain merge; no Undo, same as merging by hand) or "It's an organization" (one "marked different" pair per person, so it never comes back). No database change. Real run, read-only: Logan, Jordan Peterson, Griffin Davis, Nathan Krasney; about 1 s for the whole graph. Not seen in a browser on DJ's data (agents never sign in as DJ).
- **Paid proof run on The Cadre, 2026-12-03 (DJ's OK): FAILED, then backstopped.** DeepSeek V4 Flash, 2 calls, $0.00181. It merged The Cadre Training (right) but still called Advanced, Foundation and Performance "common word, not an organization" although Advanced and Performance showed the task line. Two fixes, uncommitted: (1) the sort prompt's "part" rule now carries a one-word course example, "not_org" says "a common word that names nothing in its context", and every candidate gets a `from:` line with the task or document it came from; (2) a free backstop: an entry whose every record (at most 3) sits in a project named like the entry is never offered for hiding, it goes to "Not sure" with "File under" (`tidyIsHome`, name-field comparison). Free replay of the same model answers: the three courses land in "Not sure", Email (from a job-search doc) stays a hide. Whether the new prompt makes the model say "part" by itself is untested: needs one more paid run (about $0.002) and DJ's OK.
