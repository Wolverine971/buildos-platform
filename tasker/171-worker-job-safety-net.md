<!-- tasker/171-worker-job-safety-net.md -->
<!-- doc-health: ignore-paths — package-relative paths inside pnpm --filter test commands -->

# 171 — Worker job safety net (Codex run)

**Status:** W0 mapped. W1 verified. W2 live in production. W3 voice-note transcription and asset image OCR verified. Other W3 jobs and W4 remain open. · **Opened:** 2026-11-28 · **Owner:** Codex · **Pri:** P2

**DJ (2026-11-28):** has spare Codex usage and wants it spent on a big, finishable job inside BuildOS. Picked "give the worker a safety net".

## What users get

Nothing they can see on the day it lands. What it buys: a background job that fails, retries or runs
twice does the right thing instead of sending a second text, skipping a daily brief, or handing an
export to the wrong person. Today some of those jobs have no test that would notice.

## What is true today (measured 2026-11-28 on `cffaacb60`)

The worker is **not** thinly tested overall: 375 test files, 139 of them on agentic chat, 36 on
Libri, 25 on agent runs, 24 on the daily brief, 21 on the project loop. The queue itself (drain,
refill, error classification, cleanup, alerts) has its own suites. So this is not a "raise coverage"
job. It is a job-by-job check of the 26 registered queue jobs (`apps/worker/src/worker.ts`, lines
514–604), with new tests only where a guarantee is missing.

Thin spots, by test files that import the job's folder (a crude count; W0 replaces it):

| Job (queue type)                                   | Entry file                                           | Source lines | Test files |
| -------------------------------------------------- | ---------------------------------------------------- | ------------ | ---------- |
| Daily text scheduling (`schedule_daily_sms`)       | `workers/dailySmsWorker.ts`                          | 488          | 0          |
| Send a text (`send_sms`)                           | `workers/smsWorker.ts`, `workers/sms/`               | 840          | 3          |
| Account data export (`user_data_export`)           | `workers/export/userDataExportWorker.ts`             | 1,122        | 1          |
| Brief narration (`generate_brief_audio`)           | `workers/briefAudio/briefAudioWorker.ts`             | 805          | 1          |
| Image and PDF reading (`extract_onto_asset_ocr`)   | `workers/assets/assetOcrWorker.ts`                   | 537          | 1          |
| Voice note transcription (`transcribe_voice_note`) | `workers/voice-notes/`                               | 255          | 1          |
| Calendar sync (`sync_calendar`)                    | `workers/calendar/calendarSyncWorker.ts`             | 371          | 2          |
| Search embeddings (`embed_onto_entity`)            | `workers/embeddings/embedEntityWorker.ts`            | 233          | 2          |
| Table AI fill                                      | `workers/tables/`                                    | 1,214        | 2          |
| Project emoji (`pick_project_emoji`)               | `workers/project-emoji/`                             | 2,094        | 2          |
| Consolidation (`consolidation_run`)                | `workers/consolidation/`                             | 3,622        | 3          |
| Project context snapshot                           | `workers/ontology/projectContextSnapshotWorker.ts`   | 633          | 3          |
| Document digest, task entities, doc mentions       | `workers/document-digest/`, `workers/task-entities/` | 832          | 2          |

Also: no test calls a registered processor by the name `worker.ts` registers it under for 20 of the
26 jobs. Tests reach the internals instead. That may be fine; W0 decides per job.

**Skip:** `freshness-radar/` (off since 2026-11-14, delete-or-revive is a DJ call in the README
residue). Do not add tests to dormant code.

## Rules for this run

1. **Follow the repo's testing doctrine, not a coverage number.** Read `docs/testing/README.md`
   ("Verification workflow", "Keep the expected result independent"), `docs/testing/COVERAGE_MATRIX.md`
   and `docs/archive/docs/testing/TEST_VALUE_AUDIT_2026-11-17.md` first. For every test, write the three lines the
   README asks for: **failure**, **trigger**, **expected result**. No snapshots, no tests that grep
   source for names, no test that mocks the behavior it judges.
2. **No paid or live calls.** No model, Twilio, Google, Supabase production or OpenRouter request.
   Do not run `pnpm agentic:prod-battery`, any `*.live.test.ts`, or anything that needs
   `apps/web/.env` secrets. Use fake transports and controllable promises, as
   `apps/worker/tests/agenticChatAbortableDeadline.test.ts` does.
3. **Tests only, unless a test finds a real bug.** A bug found gets its own small commit with the
   failing test first, and a line in "Findings" below. Do not refactor a job to make it testable
   beyond extracting a pure function or passing a dependency in. `projectLoopWorker.ts` belongs to
   tracker 173; leave its structure alone.
4. **Prove each new test can fail.** Break the production line it protects, see the test fail,
   restore it. Record the broken variant in the PR text (see the "Broken on purpose" line in
   `tasker/170-company-lookup.md` for the format).
5. **Narrow commands.** `pnpm --filter @buildos/worker exec vitest run <files>`,
   `pnpm --filter @buildos/worker typecheck`, `pnpm --filter @buildos/worker typecheck:tests`,
   `pnpm --filter @buildos/worker lint`. Do not pass `--maxWorkers`, `--pool` or `--no-isolate`.
   Postgres-backed suites (`*.postgres.test.ts`, `vitest.integration.config.ts`) count only when
   they actually ran; a skipped suite is not a pass.
6. **Never classify language with regex** (root `AGENTS.md`). A test must not bless a keyword match
   on user or model text.
7. **One PR per workstream below**, on a branch, never a push to `main`. Sessions on DJ's laptop edit
   `main` directly, so keep each PR to test files plus the minimum production change.

## Workstreams

**W0 — The map (do first, no tests yet).** For each of the 26 jobs, one row in a new
`docs/testing/WORKER_JOB_RISK_MAP.md` (path header comment required, see any file in `docs/testing/`):
job type, entry function, what a user sees if it fails, what it costs if it runs twice, and for each
of these guarantees the test that owns it or "missing":

- a job that throws is retried or dead-lettered, and is not marked complete;
- a job retried after a partial run does not repeat its outside effect (text, email, push, upload,
  model spend, a write to Google);
- a stale job (the record changed, was archived or deleted, or the user is gone) does nothing;
- a job for user A cannot read or write user B's records;
- malformed metadata is rejected before any effect.

Then stop and open the W0 PR. The map is the plan for W1–W4; DJ reads it before the rest runs.

**W1 — Things that leave the building.** `schedule_daily_sms`, `send_sms`, `send_notification`,
`project_activity_batch_flush`, `generate_brief_audio`. The failure worth catching is a duplicate or
a send after opt-out, quiet hours or a deleted account. `apps/worker/tests/briefWorker.stale.test.ts`
is the pattern to copy.

**W2 — Privacy.** `user_data_export`: the export contains only the requesting user's records, a
retry does not produce a second download link that outlives the first, and a failed export does not
report success. Check `apps/worker/tests/privacy*.test.ts` and `userDataExport*.test.ts` before
adding anything.

**W3 — Paid reads.** `extract_onto_asset_ocr`, `transcribe_voice_note`, `embed_onto_entity`,
table AI fill, `pick_project_emoji`, `workspace_suggest`, document digest, task entities, doc
mentions. The failure worth catching is paying twice for the same input, or a retry storm after a
provider 402 or 429. (OpenRouter returned 402 for about 23 hours on 2026-11-25; nothing alerted.)

**W4 — State machines.** `consolidation_run`, `sync_calendar`, `build_project_context_snapshot`,
`run_cycle`. Prefer a small set of event orders over more happy paths (root `AGENTS.md`, "Choose
checks by the failure they can expose").

Jobs the map shows as already owned (agentic chat, agent runs, the daily brief handoff, the project
loop, Libri, knowledge) get a row and no new tests.

## Done when

- `docs/testing/WORKER_JOB_RISK_MAP.md` has a row for every registered job and no "missing" cell that
  isn't either covered by a new test or marked "accepted" with a one-line reason.
- `docs/testing/COVERAGE_MATRIX.md` has a row for each boundary that gained an owner.
- Worker `vitest run`, `typecheck`, `typecheck:tests` and `lint` pass in CI on each PR.
- Each PR lists the tested revision, the commands, the broken-on-purpose variants and what it does
  not prove.

Then delete this tracker and its README row (see `tasker/README.md`, "Maintenance rule").

## Findings

- `41924f136` — A lost calendar enqueue response regenerated a reminder with a fresh send ID. Scheduling also ran for a missing account and accepted a negative lead time. The reservation now commits the reminder, transport, queue row and quota together.
- `aa185e36f` — Direct and calendar transports could bypass opt-out, double-send on overlap, drop the last reserved slot, or complete after a failed quiet-hours enqueue.
- `24f6eec0f` — An email could be submitted again after losing its receipt. A foreign delivery or mismatched channel could reach an adapter. Interrupted external dispatches were first held for reconciliation.
- `a09e6f658` — The batch processor would flush another recipient's batch. A real database replay of an owned batch emits one event.
- `af79c38fd` — Replaying after an audio upload synthesized and uploaded again. Revocation during synthesis also allowed publication.
- Working tree, 2026-11-29 (Claude) — The hold from `24f6eec0f` had no reconciler: a worker crash mid-send left the delivery pending forever and the retry died. An interrupted email now replays through the adapter, which reuses an already-sent email (the `emails` row and the web claim were already the at-most-once record). An interrupted push closes as `failed` with `interrupted: send outcome unknown, not re-sent`. `send_sms` still holds a text stuck in `sending` (`sms_dispatch_outcome_unknown`); texts are off, so settle that before turning them on.

- `67cdea673` — The personal ZIP included collaborator-authored project records and could read an object belonging to a different upload. It now selects the requester’s records and checks the stored object against the asset ID.
- `cb9a30d7b` — Overlapping builds reused multipart names and a lost completion response could erase the published archive. Each reclaimed build has its own paths, and only the current claim can publish or mark the export failed.
- `ed8f33137` — A last-minute download could outlive the export, and a saved pointer could sign the wrong archive. The route validates the selected parts and the expiry returned by Storage.

- `ddc9460d3` — At rollout, previously generated ZIPs could still be downloaded. The migration expires existing requests and returns their allowance. Only a worker that claims attempt-specific parts can publish a replacement.

- `312e1b849` — A transcription failure could modify another owner's note. Losing the response to a successful transcript save could also downgrade the note and charge the next attempt. Reads and writes now check the queue owner, writes compare the note revision, and the worker rereads the row before repeating a save.
- `a62ec4d50` — One background job made two HTTP requests on a credit error and six on a rate limit. Background transcription now returns the first limit to the queue for its normal spaced retry. The note reports failure when the queue exhausts its attempts.

### W1 verification

Tested code revision `af79c38fd`. DJ requested direct commits on main. All transport, synthesis and storage calls in these checks are fakes. The database checks use disposable local PostgreSQL.

```sh
test-gate run env VITEST_MAX_WORKERS=1 pnpm --filter @buildos/worker exec vitest run tests/dailySmsReplay.test.ts tests/smsWorkerNotificationDispatch.test.ts tests/smsWorkerOptOut.test.ts tests/notificationRetrySemantics.test.ts tests/projectActivityBatchDispatch.test.ts tests/briefAudioReplay.test.ts tests/briefAudioSynthesis.test.ts tests/schedulerSms.test.ts
test-gate run pnpm --filter @buildos/worker typecheck
test-gate run pnpm --filter @buildos/worker typecheck:tests
test-gate run pnpm --filter @buildos/worker lint
python3 scripts/database/current_schema.py --check schedule_calendar_sms_once.check.sql --check project_activity_batch_replay.check.sql
pnpm db:rehearse supabase/migrations/20261125210000_account_deletion_beta_membership.sql supabase/migrations/20261129024335_schedule_calendar_sms_once.sql --max-age-hours 720 --role-probe --check supabase/tests/schedule_calendar_sms_once.check.sql --check supabase/tests/project_activity_batch_replay.check.sql
```

97 tests passed across eight files. Both typechecks passed. Lint reported zero errors and 78 warnings. Both SQL contracts and the two-connection race passed. The rehearsal used the November 23 schema cache and included the November 25 account-deletion fix needed by the standing purge check. All four standing checks passed. Role probes found zero new failures.

**Broken on purpose.** Before the fixes, the lost-response test observed sends A, A, B. The opt-out, same-transport overlap, lost email receipt, foreign batch and lost audio receipt cases also failed against their original implementations. Removing owner filters, object recovery, eligibility, malformed-input or batch error handling made the corresponding tests fail. Suppressing the SQL quota increment and bypassing the existing flushed-batch guard each failed its database assertion.

**Release dependency.** Apply `20261129024335_schedule_calendar_sms_once.sql` before enabling daily SMS. An overlap before the first model result is saved can still incur duplicate generation. The worker cannot determine provider acceptance after an ambiguous network error. W2–W4 were open after W1.

### W2 verification

Tested code revision `ddc9460d3` on main. The ZIP tests use two synthetic accounts and inspect filenames, document content, structured data and stored file bytes. The database race uses two connections to a disposable PostgreSQL instance. The route replay uses the worker entry point and the same published row for downloads on either side of a retry.

```sh
test-gate run env VITEST_MAX_WORKERS=1 pnpm --filter @buildos/worker exec vitest run tests/userDataExportWorker.test.ts tests/userDataPanel.postgres.test.ts tests/privacyRetention.test.ts tests/privacyRetention.postgres.test.ts tests/privacyGaps.postgres.test.ts
test-gate run env VITEST_MAX_WORKERS=1 pnpm --filter @buildos/web exec vitest run download/server.test.ts src/lib/privacy/user-data.test.ts src/lib/privacy/retention-policy.test.ts src/routes/api/onto/assets/shared.storage-location.test.ts src/routes/api/account/exports/server.test.ts
test-gate run pnpm --filter @buildos/worker typecheck
test-gate run pnpm --filter @buildos/worker typecheck:tests
test-gate run pnpm --filter @buildos/worker lint
test-gate run pnpm --filter @buildos/web typecheck:tests
test-gate run pnpm --filter @buildos/web check
pnpm db:rehearse supabase/migrations/20261125210000_account_deletion_beta_membership.sql supabase/migrations/20261129165434_fence_user_data_export_completion.sql supabase/migrations/20261129170905_expire_unverified_account_exports.sql --max-age-hours 720 --role-probe
```

75 worker and database tests and 59 web tests passed. Both worker typechecks and the web application and test typechecks passed. Worker lint reported zero errors and 78 existing warnings. The rehearsal used the November 23 production schema cache and passed all four standing checks. The role probes found no new failures.

**Broken on purpose.** The original ZIP included collaborator-authored records and bytes from a mismatched asset. Removing the contact-method owner filter exposed the second account's marker. Removing the export owner filter let a foreign reference reach the claim. Tracking uploads only after acknowledgement left an obsolete part. Ignoring completion errors falsely reported success, while losing a committed response originally deleted the ready archive. PostgreSQL accepted a displaced completion before the fix, and removing the path-shape check let a foreign stored pointer publish. The original route gave a last-minute link a full hour. Ignoring Storage's actual token expiry released a late signature. Before the cutover migration, all four old requests stayed active or ready. The account panel also counted a withdrawn request against the daily allowance.

**Production rollout, November 29.** Vercel and the general Railway worker were serving the CI-verified revision `b35245c4e`. Rehearsal on a fresh schema snapshot passed all standing checks and found no new role-probe failures. Applied and recorded `20261129165434` and then `20261129170905` on linked production. The deployed function fingerprints matched the rehearsal and the attempt constraint was validated. The worker role can complete exports. The authenticated role can request exports and cannot complete them. The cutover withdrew zero requests. The worker remained healthy and the anonymous download route returned HTTP 401 for a synthetic ID.

### W3 voice-note verification

Tested code revision `a62ec4d50`. The processor tests drive two owners, changes during a simulated provider call, failures on either side of a transcript commit and repeated queue attempts. The provider-limit cases run the shared transcription client with a fake HTTP transport.

```sh
test-gate run pnpm --filter @buildos/smart-llm build
test-gate run env VITEST_MAX_WORKERS=1 pnpm --filter @buildos/worker exec vitest run tests/voiceNoteTranscriptionJob.test.ts tests/voiceNoteStorage.test.ts
test-gate run env VITEST_MAX_WORKERS=1 pnpm --filter @buildos/smart-llm exec vitest run src/smart-llm-service.test.ts
test-gate run pnpm --filter @buildos/worker typecheck
test-gate run pnpm --filter @buildos/worker typecheck:tests
test-gate run pnpm --filter @buildos/worker lint
```

22 worker and storage tests and 76 shared-client tests passed. Both worker typechecks passed. Worker lint reported zero errors and 78 existing warnings.

**Broken on purpose.** The original worker read a foreign row, accepted mismatched metadata, overwrote edited notes and repeated a paid call after a lost save reply. Removing the revision and deletion checks lost an unrelated metadata edit and allowed work on a deleted note. Ignoring pre-commit and post-commit write faults failed both replay cases. Without the provider-limit guard, the HTTP transport received two requests for 402 and six for 429 in a single attempt.

**Background transcription billing.** Tested revision `5880c8286`. PostgreSQL grants a single dispatch per note across queue rows and token changes. Only an explicit provider credit or rate rejection releases it. If a worker dies after acquiring the dispatch, queue recovery marks the unfinished note failed. The original worker can still save a late transcript. A crash before the provider even receives the request can also leave the note without a transcript.

32 worker and storage tests and 93 shared-client tests passed with synthetic audio and HTTP. Both worker typechecks and lint passed. The SQL check passed on the repository schema and on the refreshed production schema copy. Two independent database sessions contended for the same note and only the first received a dispatch. Removing the worker guard broke the overlap and restart tests. Disabling single-request mode sent up to three HTTP requests. Returning a fresh receipt on conflict failed the SQL assertion on the second delivery.

```sh
test-gate run env VITEST_MAX_WORKERS=1 pnpm --filter @buildos/worker exec vitest run tests/voiceNoteTranscriptionJob.test.ts tests/voiceNoteStorage.test.ts
test-gate run env VITEST_MAX_WORKERS=1 pnpm --filter @buildos/smart-llm exec vitest run src/smart-llm-service.test.ts src/openrouter-client.test.ts src/errors.test.ts
python3 scripts/database/current_schema.py --check voice_note_transcription_dispatch.check.sql
pnpm db:rehearse supabase/migrations/20261130030052_fence_voice_note_transcription_dispatch.sql --role-probe --check supabase/tests/voice_note_transcription_dispatch.check.sql
```

### W3 asset image OCR verification

Tested `75f9f42e2`. Upload completion and explicit re-read now use the same transactional queue admission. Two database sessions competing for one revision get one paid dispatch. Replaying after a lost response preserves that hold. A user with write access can request a new revision after failure. Credit and rate rejections release only the issuing attempt. PDF file extraction runs locally.

The worker, PDF and transcription suites passed 64 tests. The upload, re-read and storage-location suites passed 18. The production-schema rehearsal passed the role probe and all standing checks. Removing the receipt check sent an unexpected HTTP request. Removing the per-revision unique constraint let a stale status reset authorize a second payment.

```sh
test-gate run env VITEST_MAX_WORKERS=1 pnpm --filter @buildos/worker exec vitest run tests/assetOcrWorker.test.ts src/workers/assets/pdfAssetWorker.test.ts tests/voiceNoteTranscriptionJob.test.ts tests/voiceNoteStorage.test.ts
test-gate run env VITEST_MAX_WORKERS=1 pnpm --filter @buildos/web exec vitest run complete/server.test.ts ocr/reprocess/server.test.ts src/routes/api/onto/assets/shared.storage-location.test.ts
python3 scripts/database/current_schema.py --check asset_image_ocr_dispatch.check.sql --check voice_note_transcription_dispatch.check.sql
pnpm db:rehearse supabase/migrations/20261202004250_fence_asset_image_ocr_dispatch.sql --role-probe --check supabase/tests/asset_image_ocr_dispatch.check.sql
```

Indexing and the other W3 paid-read jobs remain open. The separate on-demand PDF picture-reading endpoint was outside this background job check.

## Not covered by this run

- Whether real texts, emails or pushes arrive (no live delivery).
- Model output quality.
- Database row security, except where an existing current-schema SQL check already runs.
