# BuildOS production database maintenance, December 5, 2026

## Collation repair

Between 7:53:52 and 7:57:24 p.m. Eastern, 542 application-maintainable indexes were rebuilt individually with `REINDEX INDEX CONCURRENTLY` on Supabase Postgres `17.12.0.002`. These included 182 unique indexes. Each replacement had the same index definition, a new catalog OID and physical file, and valid, ready and live flags. A separate catalog read matched every replacement to its receipt. All 2,012 physical indexes inspected outside the system catalogs had all three flags. [Index-by-index receipts](collation-rebuilt-2026-12-05.csv)

| Schema | Rebuilt | Requires Supabase owner |
| --- | ---: | ---: |
| public | 467 | 0 |
| libri | 70 | 0 |
| private | 3 | 0 |
| supabase_migrations | 2 | 0 |
| auth | 0 | 30 |
| storage | 0 | 21 |
| realtime | 0 | 8 |
| vault | 0 | 1 |

The rebuild list included default-collation text, array and trigram keys and the JSONB B-tree on document children. Six plain hash or pattern-op indexes use bytewise comparisons. Full recomputation of 21 potentially locale-sensitive stored generated columns across 20 tables found zero differing values. Read-only scans of 119 validated CHECK constraints involving regex, case conversion or application functions across 77 tables found zero violating rows.

At the beginning and end of the three-index pilot and after each subsequent batch of up to 12, the public REST and Auth probes returned HTTP 200. Each sampled gate found zero sessions waiting on locks for over two seconds and zero pending chat jobs more than 30 seconds past their scheduled start.

Postgres still records `2.39` for the default `en_US.UTF-8` collation; the host reports `2.40`. The 60 managed indexes retained their pre-maintenance identifiers. Supabase needs to confirm or complete the provider-owned work. Reconcile those results before refreshing the database collation version. [Support request draft](collation-support-request-2026-12-05.md) · [Managed index list](collation-managed-2026-12-05.csv)

## Document lock order

Document tree writes, background outline refreshes and outline writes during document version saves now acquire the project row before updating the document and invalidating its context. The outline function checks the content hash, project and deletion state at write time. The function runs with the caller's privileges. Signed-in version saves use existing row policies, the service role can call it, and anonymous clients have no execute grant.

The database test used independent sessions and checked the actual blocking relationship. With the tree writer holding the project lock, the waiting outline writer left the document row available. In the opposite order, a signed-in owner's outline write committed and the waiting tree write preserved both changes. The test checked both history versions and the final document. Duplicate, stale, mismatched, deleted and unrelated-user writes were skipped. All 17 focused worker and versioning tests passed. A service-role request through production PostgREST returned HTTP 200 and `false` for an absent document.

Both migrations passed the four standing rehearsal checks and were applied and recorded individually. Rehearsal used the December 1 Eastern schema snapshot on local Postgres 16. The tree, locking and invalidation functions and the document and project row policies checked matched live Postgres 17. The existing anonymous-role rehearsal probe had the same single failure before and after. Repository CI also has a separate baseline failure replaying the December 3 `onto.actors` retirement against an empty database. The release and its parent both failed there before CI reached these migrations.

By 8:06 p.m. Eastern, the production domain and all three Railway services were on `f9d1eb4c1`. The homepage, general worker, chat worker, Supabase REST and Auth probes returned HTTP 200. The database deadlock counter stayed at zero through 8:06:49 p.m. Eastern. This was a post-release sample; the forced concurrent write tests ran locally. [Production deployment](https://vercel.com/djwayne35gmailcoms-projects/build-os/3TAJoucwq8zw3ot5qCgXTMsWgbtW) · [Baseline CI failure on the release commit](https://github.com/Wolverine971/buildos-platform/actions/runs/47590912839)

[Local concurrency check](../../scripts/migration-rehearsal/check-document-outline-locks.mjs) · [Outline function](../../supabase/migrations/20261206004902_serialize_document_outline_write.sql) · [Version-save grant](../../supabase/migrations/20261206005955_allow_member_document_outline_refresh.sql)
