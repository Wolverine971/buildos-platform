<!-- docs/reports/production-timeouts-and-chat-timer-2026-12-04.md -->

# BuildOS production timeouts and chat worker timer trial

December 4, 2026. Times are US Eastern. The investigation used Vercel production runtime logs, Supabase gateway and Postgres logs, retained queue rows and Railway worker measurements. It follows the [seven-day polling baseline](worker-polling-2026-12-04.md).

## The 1 a.m. timeouts

Vercel recorded **25 ten-second runtime timeout messages** from 1:00 through 1:15 a.m. They affected MCP, live-work, chat reconciliation, client error tracking, project presence, the Today and Projects pages, and a calendar webhook. Supabase also slowed during the later burst. The database was still on 15.8, `pgjwt` had already been removed, and the fleet was running the original five-second timer.

| Time                | What the production records establish                                                                                                                                                                                                                                                                                                                                             |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1:03–1:07           | Four calendar webhook requests hit the Vercel deadline. Supabase gateway p95 stayed at 102–109 ms in these minutes. All four calendar jobs that recorded a 504 completed on their first retry. The calendar webhook calls the calendar sync service, which can wait on Google as well as Supabase. The available logs do not identify which operation consumed those ten seconds. |
| 1:08                | Supabase gateway traffic reached 2,852 requests in one minute.                                                                                                                                                                                                                                                                                                                    |
| 1:09:22 and 1:10:49 | Postgres logged two deadlocks. Both paired `onto_project_doc_structure_update_atomic` with a direct `UPDATE onto_documents SET outline = …`. The database recorded a wait on a document row in the first deadlock and a wait on the per-project context-version index in the second.                                                                                              |
| 1:10 and 1:13       | Gateway p95 origin time rose to 5.57 s and 7.30 s. Reads, auth and queue operations were slow together. The highest reported origin time was 48.86 s at 1:13. Across the window, Postgres recorded nine statement timeouts, including document reads, a queue claim and stale-job cleanup.                                                                                        |
| By 1:15             | Gateway p95 was 304 ms with zero gateway 5xx responses in that minute. A subsequent catalog snapshot showed zero blocked sessions.                                                                                                                                                                                                                                                |

The document-tree transaction updates the project before writing child documents. The background outline writer updates a document, then its trigger invalidates the same project's cached context. These paths can acquire their locks in opposite order. **This is the database defect to address first.** Have both writers take shared resources in a consistent order, and verify concurrent tree and outline updates preserve both results. The two deadlocks explain those failed writes. The logs do not attribute every Vercel timeout to them. [Tree-update SQL](../../supabase/migrations/20260803010000_atomic_document_structure_mutation.sql) · [Outline writer](../../apps/worker/src/workers/embeddings/documentOutlineRefresh.ts) · [Context invalidation trigger](../../supabase/migrations/20260830213000_agentic_chat_prepared_admission_hardening.sql)

From 12:58 to 1:16 a.m., **314 of 329 new queue jobs** belonged to the BuildOS test accounts, including all nine chat turns, all eight calendar jobs, and 174 of 179 embedding jobs. Test activity was a major contributor to the workload. The aggregate does not identify which script generated it or which other users experienced a timeout.

Vercel logged three degraded wake warnings in the 16-minute window. A warning means the application stopped waiting for the wake acknowledgment after 150 ms. The broadcast can still complete in the background for up to five seconds. The durable admission returned 202. The turn ending in `172d` from the pasted reconcile URL was claimed in **0.412 s** and completed. A separate turn ending in `493e` was claimed in **0.926 s** and subsequently failed. Eight of the nine retained chat jobs completed. [Web wake behavior](../../apps/web/src/lib/services/agentic-chat-v2/worker-queue-wake.server.ts) · [Calendar retry handling](../../apps/worker/src/workers/calendar/calendarSyncWorker.ts)

## One-worker comparison

One temporary Railway worker ran the deployed application revision `1c3b481d` alongside the four regular chat replicas. The two four-minute periods use the same temporary worker service and region with a fresh process for each timer setting. Health snapshots record actual empty claims against the production queue. The worker drains between periods. The four regular replicas continue to compete for any naturally arriving job.

| Production queue measurement               |     5-second control |      10-second trial |
| ------------------------------------------ | -------------------: | -------------------: |
| Observation window                         | 1:27:20–1:31:20 a.m. | 1:31:28–1:35:28 a.m. |
| Empty claims during the window             |                   45 |                   23 |
| Empty claims per minute                    |                 11.2 |                  5.7 |
| Naturally arriving chat jobs, entire fleet |                    0 |                    0 |

**The longer timer cut measured empty claims by 49%.** All 68 measured claims came from the timer. Start-up and subscription claims were excluded. Wake health stayed green at each sample. The temporary service ran in Railway US East, while the regular chat fleet ran in US West. Comparing the same temporary service in both periods controls for that placement. No natural chats arrived, so production pickup percentiles cannot be estimated from this trial.

To force a missed wake safely, a second process in the same container ran the deployed chat consumer against an isolated HTTP queue with a no-op executor. The job became eligible immediately after an empty claim. The fixture timed admission to executor start. No paid model calls or customer jobs were generated for the trial.

| Forced case, one admission per setting     | 5-second timer | 10-second timer |
| ------------------------------------------ | -------------: | --------------: |
| Wake delivered                             |           5 ms |            5 ms |
| Wake missed while channel reported healthy |        5.158 s |        10.031 s |
| Channel disconnected                       |        1.007 s |         0.991 s |

The hosted fixture includes worker scheduling and a loopback HTTP claim. It excludes Vercel admission, cross-network Realtime delivery and model execution. A separate one-hour virtual-clock regression uses the production consumer and the same fixed jitter at both settings. It observed 702 versus 355 empty timer claims, immediate handling of a delivered wake, and the existing one-second disconnected fallback. [Repeatable timer test](../../apps/worker/tests/agenticChatSafetyPolling.test.ts)

**Keep the four regular chat workers on five seconds for now.** The idle-request reduction is measurable, and a silently missed wake adds nearly five seconds for a lone available worker. Natural chat latency under load is still unmeasured at ten seconds. The temporary worker drained and was removed after the comparison.

## Postgres upgrade and observed availability

BuildOS production upgraded from **15.8.1.073 GA to 17.12.0.002 GA**. Supabase accepted the request at 1:36:17 a.m. and reported the new build healthy by 1:45:41 a.m. SQL confirmed Postgres 17.12. The security advisor cleared `vulnerable_postgres_version`. The catalog retained all 332 public tables and 11 installed extensions, the `pgjwt` removal remained recorded, and the production chat worker reconnected with healthy wake and recovery checks.

The last successful pre-upgrade REST and Auth probes were at **1:36:39 a.m.** Both first failed at **1:36:51** and first succeeded again at **1:46:52**. This was **about ten minutes of observed public unavailability**, measured every twelve seconds from one client. The REST probe read a known-absent project ID through PostgREST. The Auth probe checked its health endpoint. Supabase's preflight estimate was one hour. The latest completed logical backup visible before starting was December 3 at 9:50 a.m. Eastern.

## Remaining collation maintenance

The project database uses `en_US.UTF-8`. Postgres still records **2.39** as the database collation version, while the upgraded host reports **2.40**. SQL found zero invalid or unready indexes and zero named collation version mismatches. An index can pass those catalog checks while its entries still reflect the previous sort order. The only partitioned table uses a timestamp partition key. [PostgreSQL collation maintenance](https://www.postgresql.org/docs/17/sql-altercollation.html) · [Online index rebuilding](https://www.postgresql.org/docs/17/sql-reindex.html)

| Physical indexes outside system catalogs            | Application role has table maintenance privileges | Supabase-managed, no direct table maintenance privilege | Total |
| --------------------------------------------------- | ------------------------------------------------: | ------------------------------------------------------: | ----: |
| Default collation appears in an index key           |                                               541 |                                                      66 |   607 |
| Additional expression or partial indexes to inspect |                                               332 |                                                       7 |   339 |

The direct candidates occupy **118.8 MiB** and the additional candidates occupy **18.6 MiB**. A partial index can have a numeric key but still depend on text comparisons in its predicate. The inventory includes the access method, operator classes, ownership, size, and maintenance privilege for all 946 candidates. The managed candidates are in `auth`, `storage`, `realtime`, and `vault`. [Download the index inventory](postgres-17-collation-index-inventory-2026-12-04.csv)

1. Review index definitions, expression and predicate dependencies, and any persisted text-derived values affected by locale behavior. Identify bytewise comparisons and locale-independent predicates. Prioritize lookup and unique indexes used by live traffic.
2. For the confirmed application indexes, use fully qualified `REINDEX INDEX CONCURRENTLY` commands one at a time. Start with a small batch and compare API availability, lock waits and queue pickup with the recovered baseline. Record the old and new physical index identifiers and verify validity. Stop on a lock timeout, a new uniqueness conflict or degraded service.
3. Coordinate the managed-schema portion with Supabase through the supported owner or support path. After all affected objects have been verified, run `ALTER DATABASE postgres REFRESH COLLATION VERSION` and compare the recorded and actual versions again.

Automatic approval review rejected a database-wide concurrent reindex because it would rebuild every index in production and introduce load and lock risk beyond the confirmed scope. It did not execute. The 2,011 inventoried physical application and managed indexes had the same identifiers before and after the attempted submission. The collation version has not been marked refreshed.
