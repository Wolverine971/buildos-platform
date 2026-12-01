<!-- apps/web/docs/features/BRAIN_DUMP_ERA-SUMMARY.md -->

# Brain Dump Era: Summary

Covers the archived brain dump, phase generation, project PDF export, and brain-dump prompt docs.
The originals are in `docs/archive/apps/web/docs/` under `features/braindump-context/`,
`features/phase-generation/`, `features/project-export/`, `technical/components/brain-dump/`,
`technical/api/endpoints/braindumps.md`, `technical/api/endpoints/projects.md` and `prompts/`.

## What it was (2025 to April 2026)

- **Brain dump modal:** paste or speak stream-of-consciousness text; an LLM parsed it into
  operations (create project, add tasks, update context) that the user reviewed and accepted.
  Short dumps used one LLM call; long ones (5k+ chars) ran context and task extraction in
  parallel over SSE, with a background-job store, notifications, and auto-accept.
- **Prompt architecture:** `promptTemplate.service.ts` plus `services/prompts/core/` built new-
  project, existing-project, short-dump, and question-generation prompts from shared components.
  Dev mode saved every rendered prompt under `apps/web/docs/prompts/` for auditing.
- **Phase generation:** grouped extracted tasks into phases (`phases`, `phase_tasks`) with
  strategies for phases-only, schedule-in-phases, and calendar-optimized scheduling.
- **Project export:** browser-print PDF of a legacy project's context, replacing Puppeteer.

## What replaced it

- The **agentic chat** is the capture and execution surface (ADR:
  [`docs/architecture/decisions/2026-04-17-deprecate-brain-dump.md`](../../../../docs/architecture/decisions/2026-04-17-deprecate-brain-dump.md)).
  It creates and updates ontology entities through tools instead of a parse-then-accept batch.
- Projects live in the **ontology** (`onto_projects`, `onto_tasks`, `onto_plans`, ...). Plans and
  milestones took over from phases.
- Document export is `apps/web/src/lib/utils/document-export.ts` (docx, html, pdf) for ontology
  documents, not whole-project PDFs.

## What's still true

- `onto_braindumps` survives as capture history (`/api/onto/braindumps`, history page).
- Legacy tables `projects`, `tasks`, `phases`, `phase_tasks` still exist in the schema; nothing new
  should write to them.
- `promptTemplate.service.ts` and `services/prompts/core/` remain as compatibility code.
- `prompt-audit.ts` still writes calendar-analysis prompt audits to `apps/web/docs/prompts/` in
  dev mode. That folder is gitignored because the audits contain user data.
- Accepted regressions from the cutover: no auto-accept batch, no stream resume after reload, no
  freeform profile/contact extraction.
