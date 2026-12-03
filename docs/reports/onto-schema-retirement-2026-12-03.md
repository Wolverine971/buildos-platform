# Retiring the original `onto` schema

BuildOS production · December 3, 2026 · Read-only dependency assessment

**All 25 tables are retirement candidates.** The 21 empty tables can be removed as one group. The other four hold 44 rows worth archiving together. The dependency graph supports both steps, and a disposable PostgreSQL copy accepted both groups with `RESTRICT`. The practical benefit is clearing a second project model from the catalog. The whole schema’s tables occupy 1.42 MiB including indexes.

| Disposition | Evidence | Expected result |
| --- | --- | --- |
| Remove 21 empty tables as a group | Exact counts were zero. Their cumulative insert, update and delete counters were also zero. No populated old table has an FK to this group. | Four populated tables and their two helper functions can remain for a staged retirement. |
| Archive four populated tables | 20 templates, 20 facet values, three facet definitions and one actor. All date to November 1, 2025. | Preserve a restorable snapshot of the original vocabulary, IDs and template behavior. |
| After archive verification, remove the remaining objects | Four tables, two helper functions and two named enums. No remaining outside application object was found that requires them. | Finish with an empty-schema `RESTRICT` drop. Keep the active `public.onto_*` tables, public functions and July/August archive receipts intact. |

## What depends on the old schema

- **The dependencies are mostly internal.** There are 23 foreign keys between the old tables. Thirteen reference `onto.projects`. Projects and documents form a cycle, tasks depend on plans, versions depend on their parent documents or deliverables, and metric points depend on metrics. No table outside the schema has an inbound FK to an old table.
- **There is one connection to live account data.** `onto.actors.user_id` references `public.users.id` with `ON DELETE CASCADE`. PostgreSQL therefore maintains two internal FK triggers on `public.users`. The reference points from the old actor to the live user. Removing the referencing table retires those triggers automatically. The one old actor has a null `user_id`.
- **Both old routines have an identified purpose.** `onto.ensure_actor_for_user(uuid)` reads `public.users` and looks up or inserts into `onto.actors`. `onto.set_updated_at()` is used by five triggers on old projects, tasks, plans, deliverables and templates. Distinct functions with both names exist in `public`. BuildOS calls the public actor RPC from current product code. [Current caller](../../apps/web/src/lib/services/calendar-disconnect-service.ts) · [Historical grant to the old overload](../../supabase/migrations/20260925013000_contain_client_callable_definer_rpcs.sql)
- **The catalog walk found no outside application consumer.** I followed reverse dependencies from the namespace through its tables, relation types and arrays, routines, constraints and dependents. The objects outside `onto` were PostgreSQL’s own TOAST tables/indexes and the two FK triggers above. No outside view, materialized view, policy, user trigger, FK, function signature or column type depended on the old objects. There were no extension-owned targets, inheritance links, publication tables or subscription tables in the schema. The two standalone enums are `onto.actor_kind` and `onto.template_status`.
- **The active Data API excludes this namespace.** The production exposed-schema setting is `public,graphql_public,libri`. Its extra search path is `public, extensions`. The `anon`, `authenticated`, `authenticator` and `service_role` roles have no schema usage and no table SELECT grants on the 25 tables. The service role has an EXECUTE grant on the old actor helper, but lacks schema usage. Privileged direct SQL connections can still reach the tables.
- **Source and function-body searches found no current application caller.** I searched runtime code, SQL, migrations, scripts and configuration for old table/routine qualifications, explicit schema selection, profile headers and search paths. The executable-source match was a historical migration setting grants on the old actor helper. In deployed routine bodies, the old actor helper references its own table. The outside match `onto.table.create` is a connector operation string. No configured database/role or function search path examined named `onto`. The move to public-prefixed tables was recorded on November 1, 2025. [Architecture decision](../architecture/decisions/ADR-003-ontology-schema-public-prefix.md) · [Connector operation](../../supabase/migrations/20261202230000_connector_table_create_permission.sql)
- **Usage evidence supports retirement with one caveat.** Retained statement statistics since August 11, 2026 showed administrative lock statements naming the old schema and no matching application-role query shape. The table scan counters are nonzero. Audits and dumps can increment them. Statement statistics have evictions and unqualified SQL can evade a name search. Privileged external reporting or backup clients outside this repository need an owner check before production removal. PostgreSQL also cannot track every reference inside procedural or dynamic SQL. [PostgreSQL dependency tracking](https://www.postgresql.org/docs/15/ddl-depend.html)

## What the 44 rows contain

| Table | Rows | Comparison with the live model | Archive decision |
| --- | ---: | --- | --- |
| `onto.templates` | 20 | Twenty distinct type keys. Every row contains a nonempty schema and finite-state-machine definition. The same-named public template table is absent. All 20 creator IDs match the old actor, even though that link has no FK. | Preserve complete records, including IDs, schemas, FSMs, defaults and creator links. |
| `onto.actors` | 1 | Agent actor with the same UUID as a current `public.onto_actors` row. All compared old fields except the excluded creation timestamp match. Its user link is null. | Include once with the templates. The active actor already has its own public row. |
| `onto.facet_definitions` | 3 | All three keys exist in public. Two match after excluding creation time. The old `stage.applies_to` contains `project, plan, deliverable`. The current list contains `project, plan, output`. | Preserve the historical definition. Keep the current vocabulary authoritative. |
| `onto.facet_values` | 20 | All 20 match public by facet key and value. Labels and other non-ID/date fields match, as do parent relationships by natural key. None of the 20 surrogate UUIDs match its public counterpart. | Preserve original IDs. A copy of the public lookup table would lose those identifiers. |

I checked the most plausible ID-based references outside the schema. The four template-kind endpoints in `public.onto_edges` matched **zero** old template IDs. The five populated `public.project_daily_briefs.template_id` values also matched zero and have an FK to the brief-template table. `public.sms_messages.template_id` has its own SMS-template FK and no populated values. This was a targeted reference check. Arbitrary JSON payloads and external files were outside its scope.

## All 25 tables

Each row shows which tables would block an individual drop through a foreign key. Unqualified names in this table belong to `onto`. The actor helper, triggers and creator-ID link are described above.

| Old table | Rows | Tables referencing it | Tables it references | Disposition |
| --- | ---: | --- | --- | --- |
| `actors` | 1 | `assignments` | `public.users` | Archive rows |
| `assignments` | 0 | — | `actors` | Remove in empty group |
| `decisions` | 0 | — | `projects` | Remove in empty group |
| `deliverable_versions` | 0 | — | `deliverables` | Remove in empty group |
| `deliverables` | 0 | `deliverable_versions` | `projects` | Remove in empty group |
| `document_versions` | 0 | — | `documents` | Remove in empty group |
| `documents` | 0 | `document_versions`, `projects` | `projects` | Remove in empty group |
| `edges` | 0 | — | — | Remove in empty group |
| `facet_definitions` | 3 | `facet_values` | — | Archive rows |
| `facet_values` | 20 | `facet_values` | `facet_definitions`, `facet_values` | Archive rows |
| `goals` | 0 | — | `projects` | Remove in empty group |
| `insights` | 0 | — | `projects`, `signals` | Remove in empty group |
| `metric_points` | 0 | — | `metrics` | Remove in empty group |
| `metrics` | 0 | `metric_points` | `projects` | Remove in empty group |
| `milestones` | 0 | — | `projects` | Remove in empty group |
| `permissions` | 0 | — | — | Remove in empty group |
| `plans` | 0 | `tasks` | `projects` | Remove in empty group |
| `projects` | 0 | `decisions`, `deliverables`, `documents`, `goals`, `insights`, `metrics`, `milestones`, `plans`, `requirements`, `risks`, `signals`, `sources`, `tasks` | `documents` | Remove in empty group |
| `requirements` | 0 | — | `projects` | Remove in empty group |
| `risks` | 0 | — | `projects` | Remove in empty group |
| `signals` | 0 | `insights` | `projects` | Remove in empty group |
| `sources` | 0 | — | `projects` | Remove in empty group |
| `tasks` | 0 | — | `plans`, `projects` | Remove in empty group |
| `templates` | 20 | `templates` | `templates` | Archive rows |
| `tools` | 0 | — | — | Remove in empty group |

## Production retirement sequence

1. **Confirm privileged consumers.** Check with the owner of any direct-SQL reporting, scheduled exports or backup tooling that names this schema. Normal BuildOS web, worker and connector Data API calls have no route to it. A backup configured for all schemas can simply include the retirement snapshot in its history.
2. **Archive the schema and the four datasets.** Capture definitions for all 25 tables, the two functions, enum types, indexes, triggers, constraints, ownership and ACLs. Export the four tables in one consistent snapshot to the established private archive location. Record per-table primary-key-ordered checksums and row counts of 20, 20, 3 and 1. Restore to a disposable database with the required `public.users` structure and `public.vector` type. Verify counts, checksums and the 20 template-to-actor links. [Previous verified archive procedure](../operations/security/PHASE2_SCHEMA_RETIREMENT_2026-08-04.md)
3. **Remove the empty group.** In a new migration, take bounded locks on explicitly named targets and recheck their zero counts. Drop the 21 named tables together with `RESTRICT`. Including projects and documents in one statement handles the cycle. The four populated tables can stay at this checkpoint if the work is staged. [PostgreSQL DROP TABLE](https://www.postgresql.org/docs/15/sql-droptable.html)
4. **Retire the archived group.** Under locks, compare the archive receipts to the four live tables, including checksums so same-count edits are detected. Remove the four named tables together with `RESTRICT`, then the two schema-qualified routines, the two named enums and finally the empty schema with `RESTRICT`. A new dependent object should abort the migration. Keep historical migrations as written.
5. **Verify the boundary.** Rehearse the actual migration against a fresh snapshot with the repository’s standing checks. Verify that `public.users`, all active `public.onto_*` relations, public actor RPC and project reads still work. Confirm removal of only the two old-FK triggers from `public.users` and the expected removal of `onto`. Apply through the repository’s one-file production workflow after approval.

**Rehearsal performed.** A socket-only PostgreSQL 16.13 instance loaded the cached production schema captured December 2 at 00:47 UTC. In one rollback-only transaction, the 21-table `RESTRICT` drop succeeded and left exactly four tables. The four-table drop, helper and enum drops, and final schema drop also succeeded. Assertions checked that the public relation/index/sequence and function OID sets were identical before and after the trial drops. The trial then rolled back. Live row comparisons and dependency queries were run separately on production on December 3. The rehearsal covered DDL dependencies. Archive restoration, external-client confirmation and final migration checks remain production cutover steps. No production data was exported or changed.
