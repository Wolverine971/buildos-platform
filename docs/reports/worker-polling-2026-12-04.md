# BuildOS worker polling and Postgres upgrade readiness

Production review, December 4, 2026. The polling window matches the [original Supabase assessment](supabase-assessment-2026-12-03.html), from November 26 at 7 a.m. to December 3 at 7 a.m. Eastern, excluding the ending instant.

**Start with the dedicated chat workers’ idle timer.** Their request shape accounted for 467,526 empty claims, or 79.4% of all empty claims and 43.4% of all REST traffic. Chat queue pickup was already fast. Across 99 valid measurements, the median was 0.19 seconds and p95 was 0.47 seconds. Those are the baselines to protect in a trial.

## What the workers found

The gateway recorded 761,281 claim and recovery requests out of 1,076,250 REST requests. Both endpoints returned HTTP 200 on every recorded request in this window.

| Queue claim caller | Calls | Empty | Returned work | Empty share |
| --- | ---: | ---: | ---: | ---: |
| Dedicated chat worker | 467,625 | 467,526 | 99 batches | 99.98% |
| General worker | 122,294 | 121,250 | 1,044 batches | 99.15% |
| **All queue claims** | **589,919** | **588,776** | **1,143 batches** | **99.81%** |

The 1,143 nonempty batches returned **1,973 jobs**, counting repeated claims of the same job. For the set-returning `claim_pending_jobs` RPC, the gateway recorded `Content-Range: */*` on empty responses and `0-N/*` when it returned N + 1 rows. Every response had one of those forms.

Caller attribution is inferred from the serialized request size and region. The single-type chat request is 54 bytes with a single-digit batch size and came through California. The general worker sends its registered job-type list, and its requests were 584 or 585 bytes through Virginia or DC. Railway independently logged 99 successful chat claims across the same seven days. Railway currently shows four dedicated chat replicas and one general worker replica. [Queue claim implementation](../../apps/worker/src/lib/supabaseQueue.ts) · [Chat job registration](../../apps/worker/src/workers/agentic-chat/host/consumer.ts) · [General worker registration](../../apps/worker/src/worker.ts)

| 24 hours starting at 7 a.m. Eastern | Claims | Empty claims | Nonempty batches | Jobs returned | Recovery calls |
| --- | ---: | ---: | ---: | ---: | ---: |
| Nov 26 | 83,901 | 83,897 | 4 | 6 | 24,415 |
| Nov 27 | 83,971 | 83,923 | 48 | 59 | 24,435 |
| Nov 28 | 84,130 | 84,090 | 40 | 52 | 24,484 |
| Nov 29 | 84,262 | 84,229 | 33 | 44 | 24,544 |
| Nov 30 | 84,601 | 84,301 | 300 | 537 | 24,512 |
| Dec 1 | 84,403 | 84,157 | 246 | 428 | 24,493 |
| Dec 2 | 84,651 | 84,179 | 472 | 847 | 24,479 |

## What dead-turn recovery accomplished

**Zero recovered turns were observed across 171,362 gateway calls.** The RPC returns one JSON object even on an empty sweep. Its HTTP row count cannot tell us how many turns it recovered.

| Evidence | Result |
| --- | --- |
| Web cron, once a minute | All 10,080 stored receipts were successful and parsed. They recorded zero candidates, requeues, finalizations, reconciliations, deferrals, failures or parked turns. The separate stranded-queue reaper also timed out zero turns. |
| Dedicated chat workers, every 15 seconds per replica | Across Railway production deployments, the worker logged zero reports of candidates or parked turns. Positive queue-claim logs were present on each of the seven days. One worker logged a 10-second recovery RPC timeout on Dec 3 at 1:19 a.m. Eastern. Its server-side outcome is unknown. |
| Gateway cross-check | 161,311 requests matched the worker’s 45-byte workflow-handoff payload. 10,051 matched the web cron’s 46-byte payload. The web cron has 29 more stored receipts than gateway entries of its shape. These sources count different events, and the reason for the difference is unresolved. |

The workers handle workflow-specific recovery. The web cron passes `p_workflow_handoff: false`. The worker only emits a recovery report when there is a candidate or a parked turn. With zero observed recoveries, this window supplies no observed crash-to-recovery latency. [Worker sweeper](../../apps/worker/src/workers/agentic-chat/host/stalled-recovery.ts) · [Worker report logging](../../apps/worker/src/workers/agentic-chat/host/composition-root.ts) · [Web cron](../../apps/web/src/routes/api/cron/agentic-chat-stale-turns/+server.ts)

## How long ready jobs waited

Queue-start latency is the time from eligibility to the database claim. It excludes intentional scheduling delays, job execution and model response time.

| Retained jobs with valid timing | Jobs | Median | p95 | p99 | Longest |
| --- | ---: | ---: | ---: | ---: | ---: |
| **All job types** | **1,962** | **1.68 s** | **4.80 s** | **5.15 s** | **10.05 s** |
| Chat turns | 99 | 0.19 s | 0.47 s | 0.59 s | 0.67 s |
| Entity embeddings | 999 | 1.57 s | 4.65 s | 4.96 s | 9.31 s |
| Knowledge document mentions | 316 | 4.40 s | 4.88 s | 5.00 s | 5.58 s |
| Task entity extraction | 197 | 1.20 s | 5.60 s | 9.24 s | 10.05 s |

The cohort includes 1,967 retained queue rows whose latest `started_at` fell in the window. Five chat rows had a start just before their calculated eligibility time, by up to 35 milliseconds. They were excluded from the percentiles. Fourteen of the 1,967 rows had a nonzero attempt counter. The gateway counts each claim, while a retained queue row has one latest start timestamp. No retained job eligible in the window still had a null `started_at` at review time.

```sql
with starts as (
  select job_type,
         extract(epoch from started_at - greatest(created_at, scheduled_for)) as wait_s
  from public.queue_jobs
  where started_at >= timestamptz '2026-11-26 12:00Z'
    and started_at <  timestamptz '2026-12-03 12:00Z'
)
select job_type, count(*) as jobs,
       percentile_cont(array[0.50, 0.95, 0.99]) within group (order by wait_s) as percentiles_s,
       max(wait_s) as longest_s
from starts
where wait_s >= 0
group by grouping sets ((job_type), ());
```

## First change to test

Test a longer healthy-wake idle timer on one chat replica. For example, compare 10 seconds with the current 5 seconds. A live replica after the audit window had a healthy wake subscription and 108 empty claims since startup, of which 106 were timer-triggered. The service already tracks claim reason and wake health. Collect those counters per replica across restarts, along with fleet-wide chat pickup latency. A single replica handles too few chat jobs for its own p95 to be a reliable rollout decision. [Wake-aware polling](../../apps/worker/src/lib/supabaseQueue.ts) · [Chat configuration](../../apps/worker/src/workers/agentic-chat/host/config.ts)

Compare empty timer claims per replica-hour, chat p95 and p99, and pickup after a missed wake against the five-second baseline. A dropped wake can make a job wait for the full idle timer. Exercise that case in isolation before expanding. Keep the existing fallback for a disconnected wake channel and the 15-second recovery sweep during this trial. A separate recovery change would need a timed worker-loss test covering both ordinary chat turns and workflow handoffs. [Turn lease timing policy](../../packages/shared-types/src/agentic-chat-worker-contract.ts)

## Postgres upgrade preflight

The December 4 production migration removed `pgjwt` with `RESTRICT`. The production catalog confirmed it was absent, and the migration ledger recorded version `20261204053048`. The local rehearsal passed its four standing checks against a cached schema. Because that schema omits hosted extensions, a separate production transaction tested the actual restricted drop and rolled it back before the final application. [Migration](../../supabase/migrations/20261204053048_remove_unused_pgjwt.sql)

| Supabase Management API after removal | Result |
| --- | --- |
| Installed build | `15.8.1.073` GA |
| Offered build | `17.12.0.002` GA, the only target returned |
| Estimated upgrade duration | **1 hour**. Plan for the database and dependent services to be unavailable during that window. |
| Eligibility | Eligible. Zero validation errors, unsupported extensions or objects listed for removal. |
| Remaining warning | `collation_reindex_required`. Account for the flagged index rebuild when planning maintenance. |
| Upgrade status | No upgrade in progress. |

The build and duration came from this project’s `/upgrade/eligibility` response. Supabase publishes the downtime behavior in its [upgrade guide](https://supabase.com/docs/guides/platform/upgrading).
