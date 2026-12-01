<!-- tasker/173-giant-files-split.md -->

# 173 — Split the three giant files (Codex run)

**Status:** In progress. Part 1 Steps 0–7 are on main. Steps 8–10 are in the local working tree for review. Wakes trackers 48 and 62. · **Opened:** 2026-11-28 · **Owner:** Codex · **Pri:** P3

**DJ (2026-11-28):** has spare Codex usage; picked this as one of three cleanup runs. That is the
"selected as its own focused workstream" that tracker 48 was waiting for.

## What users get

Nothing they can see. What it buys: changes to document editing, chat and Project Review stop being
slow and risky to land. Each of these files has kept growing while parked.

| File                                                        | Lines today | Plan                                                                   |
| ----------------------------------------------------------- | ----------- | ---------------------------------------------------------------------- |
| `apps/worker/src/workers/project-loop/projectLoopWorker.ts` | 4,364       | This tracker, Part 1 (no plan existed)                                 |
| `apps/web/src/lib/components/ontology/DocumentModal.svelte` | 5,270       | [Tracker 48](48-document-modal-decomposition.md), W0–W6                |
| `apps/web/src/lib/components/agent/AgentChatModal.svelte`   | 3,695       | [Tracker 62](62-agent-chat-modal-state-orchestration-decomposition.md) |

Measured 2026-11-28 on `cffaacb60`.

## Order, and why

1. **Project loop worker first.** The 22 focused worker suites exercise the existing queue entry and its
   collaborators. The before-and-after checks can run locally.
2. **Document modal second.** Tracker 48 has a finished plan, locked decisions and 11 focused tests.
3. **Chat modal last.** Tracker 62 starts with an investigation, and it is the most-used surface in
   the product. Its chat core already moved to `packages/agentic-chat-client`.

Parts 2 and 3 change screens that Codex cannot look at (browser checks are paused repo-wide, see
`docs/testing/COVERAGE_MATRIX.md`, "Built application"). **Their PRs wait for DJ to click through
before merging.** Part 1 can merge on green CI.

## Rules for all three parts

1. **Behavior stays the same.** No redesign, no new feature, no bug fix folded in. A bug found on
   the way gets its own commit with a failing test first, and a line under "Findings".
2. **Move, then improve.** First commits only move code between files with imports fixed. Any
   reshaping comes after, in separate commits, so a reviewer can read the diff.
3. **The existing tests are the reference.** Run them before the first move and after every step.
   Do not edit a test to make a move pass; if a test reaches a private name, export it from the new
   module and say so. Do not mock the behavior being judged (root `AGENTS.md`).
4. **No paid or live calls.** No model, production database, Google or OpenRouter request. No
   `pnpm agentic:prod-battery`, no `*.live.test.ts`.
5. **Never classify language with regex** (root `AGENTS.md`). Moving existing code is fine; do not
   add new keyword matching on user or model text.
6. **One PR per step, on a branch**, never a push to `main`. Sessions on DJ's laptop edit `main`
   directly; rebase before each step rather than batching weeks of work.
7. **Tracker 172 touches `DocumentModal.svelte` once** (a comment on one `{@html}`). If 172 has not
   merged, leave that line alone and let 172 rebase.
8. Narrow commands only; do not pass `--maxWorkers`, `--pool` or `--no-isolate`.

## Part 1 — `projectLoopWorker.ts`

It holds about 80 top-level functions. The folder already has the shape to follow: `generators.ts`,
`cleanupAutoApply.ts`, `enqueue.ts`, `auditEnqueue.ts`, `reviewRollup.ts`, `driftEvidence.ts` and
friends were split out earlier and each has its own test file.

- **Step 0 — inventory, no code moved.** Group the 80 functions by what they do (job admission and
  claim, cancellation and stall reclaim, detector runs, audit synthesis, suppression, persistence,
  the `processProjectLoopJob` entry). Write the grouping and the target file for each group into
  this tracker under "Part 1 plan". Note which tests cover each group. Open that as the first PR.
- **Steps 1..n — one group per PR.** Pure helpers first, the entry function last.
  `processProjectLoopJob` keeps its name and its export path, because `apps/worker/src/worker.ts`
  registers it and tests import from this file.
- **Target:** `projectLoopWorker.ts` under 800 lines, holding the entry function and wiring only.
  No new file over 1,000 lines.

```bash
cd apps/worker
pnpm --filter @buildos/worker exec vitest run tests/projectLoop*.test.ts tests/projectCleanup*.test.ts tests/projectReviewRollup.test.ts tests/projectAuditEnqueueActiveRun.test.ts tests/projectReviewV2.postgres.test.ts
pnpm --filter @buildos/worker typecheck && pnpm --filter @buildos/worker typecheck:tests
pnpm --filter @buildos/worker lint
```

`tests/projectReviewV2.postgres.test.ts` needs a local PostgreSQL. If it is skipped, say so; a
skipped suite is not a pass.

Use `docs/product/PROJECT_REVIEW_TAXONOMY.md` for names in any new file or comment.

## Part 2 — `DocumentModal.svelte`

Follow [tracker 48](48-document-modal-decomposition.md) as written: its seven locked decisions, its
target folder `document-modal/`, and W0–W6 in order. Its line counts are from August (4,647); the
file is 5,270 now with 18 direct `fetch` calls, so redo W0's inventory before trusting the plan.
Read `apps/web/AGENTS.md` first, and run the official Svelte autofixer on every new component.

```bash
pnpm --filter @buildos/web exec vitest run <the DocumentModal test files named in tracker 48>
pnpm --filter @buildos/web exec eslint <changed files>
pnpm --filter @buildos/web check
```

**DJ check before merge:** open a document from a project page and from a task, type, wait for
autosave, publish and unpublish a public page, move it in the tree, open a version, on desktop and
at phone width.

## Part 3 — `AgentChatModal.svelte`

Follow [tracker 62](62-agent-chat-modal-state-orchestration-decomposition.md): finish its
investigation first and write the result into 62 before moving code. Controllers for history, URL,
pending changes and capture receipts already exist (2026-10-18..10-26); extend that pattern, do not
start a second one. `apps/mobile` shares the chat core through `packages/agentic-chat-client`, so a
change there needs `pnpm --filter @buildos/agentic-chat-client exec vitest run` and the mobile
typecheck.

**DJ check before merge:** send a message, stop it mid-answer, reopen the chat, approve and reject
a proposed change, attach a file, on desktop and at phone width.

## Done when

- `projectLoopWorker.ts` is under 800 lines, and the worker tests, typecheck and lint pass in CI.
- Tracker 48's exit condition is met and DJ has clicked through.
- Tracker 62's exit condition is met and DJ has clicked through.
- Each PR lists the tested revision, the commands, and what it does not prove.

Then delete trackers 48, 62 and this one, with their README rows (see `tasker/README.md`,
"Maintenance rule"). If Part 1 finishes and Parts 2–3 stall, close Part 1 here and re-park 48 and 62.

## Part 1 plan

At `94cae548d`, the TypeScript syntax tree has **80 top-level function declarations** in
4,364 lines. Six test files import this module directly. The worker registration and all ten
existing exports keep their current import path. Use re-exports for moved public symbols,
including the same `CompleteAuditSynthesisError` class so queue retry checks retain their identity.

### Extraction order

Each row is a separate PR. Paths are relative to `apps/worker/src/workers/project-loop/`.
Test names below are basenames under `apps/worker/tests/` with `.test.ts` omitted. Tests
described as indirect cover a caller or collaborator. They do not assert every field or query.

| Step and target | Functions and boundaries | Existing evidence |
| --- | --- | --- |
| 1. Detector reporting → existing `detectorFailure.ts` | `getErrorMessage`, `getProviderRequestId`, `buildSkippedLensSummary` and the two generator label maps. All callers are in the light review pass. | `projectLoopDegradedRun` checks the visible timeout summary, retained drift finding, provider request ID and cost-cap skips. `projectLoopDetectorFailure` covers the adjacent classification. |
| 2. Shared value readers → `reviewValues.ts` | `asRecord`, `asString`, `asUnknownArray`, `parseDecisionFeedback`, `parseDateMs`, `nowIso`. Keep their null, trimming and clock semantics for both review and audit callers. | `projectLoopAuditSynthesis`, `projectLoopDegradedRun` and `projectLoopWorkerCompleteAuditClaim` exercise consumers indirectly. |
| 3. Audit evidence catalog → `auditEvidence.ts` | `compactAuditText`, `auditEvidenceRef`, `auditEvidenceKey`, `buildCompleteAuditEvidenceCatalog`, `describeAuditEvidenceCatalog`, `auditCatalogEntry`, `auditProse`, `sanitizeAuditEvidenceRefs`, `auditTargetRecords`, `withAuditRecommendationTargets`, `suggestionEvidenceType`, `auditEvidenceToSuggestionEvidence`. Keep the handle prefix, catalog bound and allowed target types here. | `projectLoopAuditSynthesis` exercises handle and legacy numeric citations, unknown handles, prose, target IDs and fallback evidence. |
| 4. Recommendation identity and ordering → `auditRecommendations.ts` | `asAuditDimensionKey`, `auditRecommendationRole`, `recommendationRiskTier`, `sortAuditRecommendationsForDecision`, `recommendationMemoryKey`, `auditRecommendationKey`, `storedAuditRecommendationKey`, `auditChildSuggestionKey`, `openAuditRecommendationKey`. Preserve the title fallback for older rows. | `projectLoopAuditSynthesis` covers reworded decisions, dimension/record deduplication and stored draft identity. |
| 5. Deterministic audit packet → `completeAuditPacket.ts` | `computeAuditMetrics`, `dimension`, `withoutDimensionRecommendations`, `buildCompleteAuditPacket` and its inferred `CompleteAuditPacket` type. Use type-only imports wherever the catalog or readers need the shape. | `projectLoopWorkerCompleteAuditClaim` runs the builder with fixture rows. `projectLoopAuditSynthesis` starts from a supplied packet, so it cannot prove every scaffold field. |
| 6. Synthesis decoding → `auditSynthesisResult.ts` | `asAuditRating`, `asDeliveryConfidence`, `asRecommendationRole`, `asRecommendationPriority`, `sanitizeAuditFindings`, `sanitizeAuditDimensionUpdates`, `sanitizeAuditRisks`, `sanitizeAuditOpenQuestions`, `sanitizeAuditRecommendations`, `mergeAuditRecommendations`, `auditPriorityForRating`, `recommendationsFromDimensionUpdates`, `recommendationsFromOpenQuestions`, `removePreviouslyReviewedRecommendations`, `applyCompleteAuditSynthesis`. Move the raw envelope types with their decoder. | `projectLoopAuditSynthesis` exercises unsupported evidence, fallback actions, resolved dimensions and suppression. |
| 7. Synthesis request → `completeAuditSynthesis.ts` | `describeAuditScaffold`, `synthesizeCompleteAuditPacket`, the system prompt, timeout and synthesis error. Import the shared model tag from `auditSynthesisResult.ts`. Preserve the same usage callback and abort signal. | `projectLoopAuditSynthesis` checks prompt content. `projectLoopWorkerCompleteAuditClaim` forces model failure and abort on both resolution and rejection. |
| 8. Prior decisions and suppression → `reviewDecisions.ts` | `loadPriorDecisions`, `loadDecidedSuggestionKeys`, their distinct status sets and lookbacks. Keep delegated rows in suppression and open findings available for confirmation. | `projectLoopSuppression` directly tests keys in `generators.ts`. `projectCleanupRollup` checks decisions passed to the generator. Neither directly proves the database predicates. |
| 9. Project context → `reviewContext.ts` | `loadLoopContext`, `loadDocumentFacts`, `loadLoopStartHere`, the full/compact document windows and project eligibility. Both job modes call this loader. | `projectLoopDegradedRun` exercises the Workspace exclusion. `projectLoopsShared` covers tree/recency helpers. `projectCleanupRollup` uses a supplied context. |
| 10. Audit history → `auditMemory.ts` | `loadAuditRecentActivity`, `loadAuditMemory`, history row types and lookbacks. Share the activity window used in the packet. | `projectLoopWorkerCompleteAuditClaim` exercises readers indirectly. The decision fixtures in `projectLoopAuditSynthesis` start after the database reads. |
| 11. Suggestion writes and cleanup → `reviewSuggestionStore.ts` | `isProjectLoopCancellationInsertError`, `createCodedDatabaseError`, `insertProjectLoopSuggestionRows`, `supersedePendingSuggestionsForFailedRun`, `supersedeOlderProjectManagerBriefs` and their row types. Preserve the two recognized parent constraints. | `projectLoopCancellation` asserts the database error code and constraint. `projectLoopWorkerCompleteAuditClaim` checks failed-run cleanup filters. |
| 12. Audit follow-ups → `auditFollowups.ts` | `buildAuditChildSuggestionDrafts`, `createAuditChildSuggestions`, `supersedeOlderReadyAudits`, child-row types and maximum. Preserve carried links when retiring older audits. | `projectLoopAuditSynthesis` tests draft identity and row shape. The claim fixture exercises publication indirectly and has limited coverage of multi-audit carry-forward writes. |
| 13. Claim, cancellation and retry → `reviewRunState.ts` | `claimLoopRun`, `requeueInterruptedLoopRun`, `requeueInterruptedAudit`, `failRun`, `failCompleteAuditState`. Keep the job ID and start-time predicates at the write sites. The periodic stall sweeper already lives in `enqueue.ts`. | `projectLoopDegradedRun` and `projectLoopWorkerCompleteAuditClaim` exercise stale, fresh and newer claims and abort recovery. `projectLoopStallReclaim` covers the separate sweeper. |
| 14. Debounced jobs → `reviewSignalJob.ts` | `scheduleDebouncedProjectReviewSignalWakeup`, `processDebouncedProjectReviewSignalJob`, `runClaimedProjectReviewSignal` and their signal row. Preserve light review enqueue before audit enqueue. | `projectLoopDebouncedReviewSignal` covers not-yet-due, lost claim, same-job resume and final failure. `projectAuditEnqueueActiveRun` covers the downstream audit gate. `projectLoopEnqueueGate` and `projectLoopOwnerResolution` exercise the enqueue path. |
| 15. Complete Project Audit job → `completeProjectAuditJob.ts` | `processCompleteProjectAuditJob` owns the paired claims, durable ready packet, publication and completion. A retry after the ready write completes the run without synthesizing again. | `projectLoopWorkerCompleteAuditClaim` checks that sequence and counts model calls across attempts. A model result lost before the ready write is a separate coverage gap. |
| 16. Light review checks → `reviewChecks.ts` | `getProjectLoopJev` with its lazy cache, `loadOpenRadarConcerns`, `loadDriftEvidenceForRun`, and the nested generator/skip functions in the entry. Keep one shared usage budget and the ownership checks around the parallel detectors. Pass the same Jev client to cleanup auto-apply. | `projectLoopDegradedRun`, `projectLoopGenerators`, `projectLoopLensInputs`, `projectLoopTaskPairs`, `projectLoopDriftEvidence`, `projectLoopDriftFixes`. |
| 17. Reconcile findings → `reviewPassFindings.ts` | Extract the block that suppresses proposals, stamps scoped fingerprints and writes deterministic lineage events (original lines 3821–4019). Reuse `reviewRollup.ts` and `reviewRollupStore.ts`. Signal the first successful write phase at the existing `rollupPersisted` boundary. | `projectLoopSuppression`, `projectReviewRollup`, `projectLoopCancellation` and `projectLoopDegradedRun`. |
| 18. Judge the cleanup list → `reviewPassCleanup.ts` | Extract verification, synthesis, judgment and auto-apply after that boundary. Keep the lazy gateway writers, budget fallback and order of writes. Leave terminal completion, inbox sync and failure handling together in the caller. | `projectCleanupRollup`, `projectCleanupAutoApply` and `projectLoopDegradedRun` cover judgment, gateway writes and loss of ownership across synthesis. |
| 19. Queue entry → `projectLoopWorker.ts` | Retain `processProjectLoopJob` and `isProjectAuditTriggerReason` here. Compose the feature gate, owner check, mode dispatch and light pass from the extracted phases. The original entry alone spans 865 lines (3500–4364), so moving only its siblings cannot meet the 800-line target. | `projectLoopJobIdentity`, `projectLoopDebouncedReviewSignal`, `projectLoopWorkerCompleteAuditClaim` and `projectLoopDegradedRun` import the real entry. `projectLoopQueueAbortGrace` exercises the enclosing queue. |

Keep existing exported names available from the worker during the moves. Types may cross the
module boundary with `import type`. Runtime helpers must have a single owner, with no import
back into the queue entry. Recount the entry and each destination after its PR.

Step 2 (`15061df4a`) moves the six shared readers to `reviewValues.ts` (35 lines).
The worker entry goes from 4,318 to 4,291 lines.

Step 3 (`e7beff9d3`) moves the audit evidence catalog to `auditEvidence.ts` (318 lines).
The worker entry goes from 4,291 to 3,996 lines and retains its ten exports.

Step 4 (`db73b83a3`) moves nine recommendation identity and ordering helpers to
`auditRecommendations.ts` (124 lines). The worker entry goes from 3,996 to 3,893 lines.

Step 5 (`2a99c7829`) moves the deterministic audit packet builder, metrics and dimension helpers
to `completeAuditPacket.ts` (439 lines). The worker entry goes from 3,893 to 3,480 lines and retains its ten exports.

Step 6 (`6e3101dee`) moves the 15 synthesis decoding functions and six raw response types to
`auditSynthesisResult.ts` (496 lines). The worker entry goes from 3,480 to 3,009 lines and keeps
all ten exports, including `applyCompleteAuditSynthesis`.

Step 7 (`8a1e00e51`) moves the synthesis request, system prompt, scaffold formatting and retryable
synthesis error to `completeAuditSynthesis.ts` (239 lines). The worker entry goes from 3,009 to
2,773 lines and retains its ten exports.

Step 8 moves the prior-decision and suppression-key loaders to `reviewDecisions.ts` (104 lines).
Prior decisions use the update date. Suppression keys use the creation date and include delegated
suggestions. The worker entry goes from 2,773 to 2,674 lines and retains its ten exports.

Step 9 moves the context loader shared by light reviews and complete audits to `reviewContext.ts`
(216 lines), including project eligibility, the 40 full and 200 compact document limits, document
facts and START HERE sections. The worker entry goes from 2,674 to 2,463 lines and retains its ten exports.

Step 10 moves the audit history readers and their row types to `auditMemory.ts` (166 lines).
The activity reader and packet builder share the 30-day window. Prior recommendation decisions
use a 90-day window. The worker entry goes from 2,463 to 2,332 lines and retains its ten exports.

### Local baseline

On `94cae548d`, the 22 focused worker suites passed 257 tests. The disposable PostgreSQL
suite passed seven more. It exercises Agentic Chat's Project Review specialist through SQL
admission and completion. The light review and Complete Project Audit queue tests above use
database and provider doubles. The PostgreSQL result applies to the specialist.

The Part 1 command expands the test filenames from the worker directory. In a fresh checkout, run
`pnpm --filter @buildos/web exec svelte-kit sync` first for the specialist's web-side import.
Both worker typechecks passed (zero test-type errors). Worker lint reported 78 warnings and zero
errors, and the HTTP module size guard passed.

## Findings

- Adding the build-request flag on `288a9889a` exceeded the worker and canonical project-creation tool budgets. [Worker fix 855504ee6](https://github.com/Wolverine971/buildos-platform/commit/855504ee65ff2df37a25d3f2691bc4c7dcb778ef) saves 458 bytes per affected request. [Catalog fix f7efcf1ad](https://github.com/Wolverine971/buildos-platform/commit/f7efcf1ad10ec0d47f233219b2ffbfab86fe12c7) saves 214 characters per affected request.
- The OpenRouter balance-alert test on `2f9b900ee` read the email subject from a fake typed with only `alertId`, blocking the web test typecheck. [Upstream test fix d446c5594](https://github.com/Wolverine971/buildos-platform/commit/d446c5594c973ea7ab0f8a713809dfe5a0ce1012). The same change introduced an unregistered billing endpoint. Main registered the credits endpoint in the [provider privacy check](https://github.com/Wolverine971/buildos-platform/commit/66d08f21b0562d34b0dd9f2fb3d296b9929f2cb3).
- The PDF changes on `7c1897bf4` blocked CI on composer and test types, the provider privacy check, and two prompt budgets. [PR #89](https://github.com/Wolverine971/buildos-platform/pull/89) fixed those separately. The canonical project prompt fell from 101,644 to 100,314 characters.
