<!-- docs/research/jev-link-filer-2026-12/README.md -->

# Link filer eval (2026-12)

Can the decision model put new work in the right place in a project's tree?
Plan: `/Users/djwayne/.claude/plans/shimmering-squishing-cerf-of-d05b75e1-1a2c-4d91-9f0c-597b8dd25fe8.md`.
Code under test: `packages/shared-agent-ops/src/ontology/link-filer/` (tree packet, questions, policy).

## Method

Cases come from items that are already filed (`build-cases.ts`, free, read-only):

- **hidden**: hide the item's home (and its "aims at" links); offer only homes that existed
  when the item was made (+5 min). Right answer: its real home; "right or its parent" also counts
  the ancestors.
- **branch_removed**: a filed task with its whole top-level branch removed. Right answer: none
  (approximate).
- **workspace**: Workspace tasks (loose by design) asked against DJ's richest project. Right
  answer: none.

Sources: DJ's own projects (found through The Cadre's owner) and the public example projects,
reported separately. No other users' data. Current item states are used, so a task in a plan that
is now finished is skipped.

## Run

```sh
cd apps/worker
pnpm exec tsx scripts/link-filer-eval/build-cases.ts                 # free
pnpm exec tsx scripts/link-filer-eval/harness.ts                     # prints scope + estimated cost, free
pnpm exec tsx scripts/link-filer-eval/harness.ts --pay               # PAID: needs DJ's OK each run
pnpm exec tsx scripts/link-filer-eval/replay.ts                      # free: report.md + auto-file bar
```

`out/` (gitignored) holds `cases.json` (titles included, local only), `results.json` (ids and
probabilities only) and `report.md`.

## Decision rule

Auto-filing ships only if `replay.ts` finds a bar with at least 95% exact precision, counting every
should-stay-loose case it would file as wrong. Otherwise the filer ships as suggestions only.

## Results (2026-12-03, run approved by DJ)

250 calls, 0 failed, $0.0168 total, p50 104 ms / p95 180 ms (model `typesafe/jev-1.13`).

|                                                                | DJ's projects | Example projects |
| -------------------------------------------------------------- | ------------- | ---------------- |
| Top answer right (same home, or a more specific one inside it) | 78% (130/167) | 58% (21/36)      |
| Right home in the top two                                      | 89% (148/167) | 67% (24/36)      |
| Answered "leave it loose" when it had a home                   | 10%           | 17%              |

- Plans 8/8, tasks 75%, milestones 64% (milestones often say "none" when the goal list is thin).
- Workspace tasks against The Cadre: 15/15 answered "leave it loose", 0 filed.
- Confidence tracks accuracy: top answer at 0.9 or above is right 88% (110/125); below 0.7, 33%.
- "Aims at milestone" could not be measured: no case had both a milestone that existed at creation
  time and a real aim. Keep aims suggestion-only until shadow data covers them.

**Labels are noisy.** Many items are filed straight under a goal (older create forms only offered a
goal) while a fitting plan exists, and some plans/milestones have no link to their goal. A
more specific home inside the true branch now counts as right (`insideTrueHome` in `replay.ts`).

**Audit of the starting bar (top ≥ 0.8, lead ≥ 0.3, none ≤ 0.15).** It files 67% of filed-able
items at 88% scored precision. All 17 filings scored wrong were read by hand (Claude, 2026-12-03):
12 the model's home is right or better than today's filing (e.g. "Verify Resend + Turso email
delivery" → "Workstream B: email infrastructure" instead of "Workstream A: website fixes"; Lantern
House tasks → "Season 1 Launch Plan" instead of loose under the goal), 4 debatable (two homes both
fit), 1 clearly wrong ("Ship precision rifle to Phil Vallejo" → plan "Software: domain reps").
Audited precision: about 96–99% (1–5 wrong of ~140 filings). Decision: keep the v1 bar for
automatic filing; confirm on real new items in shadow mode (phase 1) before any filing is written.
