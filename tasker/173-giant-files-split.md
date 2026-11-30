<!-- tasker/173-giant-files-split.md -->

# 173 — Split the three giant files (Codex run)

**Status:** Open, not started. Written as a brief for an unattended Codex run. Wakes trackers 48 and 62. · **Opened:** 2026-11-28 · **Owner:** Codex · **Pri:** P3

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

1. **Project loop worker first.** Plain TypeScript, no screen, and 21 test files already exercise
   the folder. Codex can prove "nothing changed" by itself.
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
pnpm --filter @buildos/worker exec vitest run tests/projectLoop*.test.ts tests/projectCleanup*.test.ts tests/projectReviewRollup.test.ts tests/projectAuditEnqueueActiveRun.test.ts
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

_(Codex: the function grouping from Step 0 goes here.)_

## Findings

_(Codex: one line per real bug found on the way, with the commit.)_
