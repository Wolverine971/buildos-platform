# BuildOS support request for managed indexes after the PostgreSQL 17 upgrade

**Project** `iwifjtlebphefldmwbkh`, US West (Oregon), database `postgres`, Supabase Postgres build `17.12.0.002`.

After the December 4 upgrade, the database still records version `2.39` for its default `en_US.UTF-8` libc collation. The host reports `2.40`. On December 5 we rebuilt and verified 542 application-maintainable indexes individually using concurrent reindexing. The database still reports the mismatch.

**Request** Please verify the attached 60 candidate indexes on Supabase-managed tables. Rebuild affected indexes under their owner roles, or confirm which ones already use the new sort rules. Our project database role lacks the required table maintenance privilege. Please also check whether any other provider-managed objects need maintenance before we record the new database collation version.

| Schema | Table owner | Indexes |
| --- | --- | ---: |
| `auth` | `supabase_auth_admin` | 30 |
| `storage` | `supabase_storage_admin` | 21 |
| `realtime` | `supabase_realtime_admin` | 8 |
| `vault` | `supabase_admin` | 1 |

Please let us know if a maintenance window is required. On completion, please provide the index names, actions taken, and completion time so we can reconcile the catalog and verify the database collation version. The attachment contains only catalog metadata.

[Managed index list with table names and pre-repair physical identifiers](collation-managed-2026-12-05.csv)
