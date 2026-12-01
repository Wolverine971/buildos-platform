<!-- docs/README.md -->

# BuildOS docs

BuildOS turns messy thinking into structured work. People talk or type the way they think, and
BuildOS organizes it into projects, tasks, goals, documents and context they keep working on with
an agent. It goes by several descriptions (a thinking environment for people making complex
things, a project workspace you can talk to, a place to work with agents), and none of them is the
only correct one.

This folder holds docs that span more than one app. App docs live with their apps:
[`apps/web/docs/`](../apps/web/docs/README.md), [`apps/worker/docs/`](../apps/worker/docs/README.md),
[`apps/mobile/`](../apps/mobile/AGENTS.md). Package docs live in each `packages/*/README.md`.

## Start here

| If you need to…                    | Read                                                                                                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Understand how a chat turn works   | [architecture/AGENTIC_CHAT_ARCHITECTURE.md](architecture/AGENTIC_CHAT_ARCHITECTURE.md)                                                                                   |
| See how web and workers talk       | [architecture/diagrams/WEB-WORKER-ARCHITECTURE.md](architecture/diagrams/WEB-WORKER-ARCHITECTURE.md), [QUEUE-SYSTEM-FLOW.md](architecture/diagrams/QUEUE-SYSTEM-FLOW.md) |
| Find your way around the monorepo  | [MONOREPO_GUIDE.md](MONOREPO_GUIDE.md), [DEPLOYMENT_TOPOLOGY.md](DEPLOYMENT_TOPOLOGY.md), [TASK_INDEX.md](TASK_INDEX.md)                                                 |
| Test something                     | [testing/README.md](testing/README.md), [testing/TEST_ACCOUNTS.md](testing/TEST_ACCOUNTS.md), [testing/agentic-chat-gate.md](testing/agentic-chat-gate.md)               |
| Use Project Review terms correctly | [product/PROJECT_REVIEW_TAXONOMY.md](product/PROJECT_REVIEW_TAXONOMY.md)                                                                                                 |
| Set up environment variables       | [operations/environment/DEPLOYMENT_ENV_CHECKLIST.md](operations/environment/DEPLOYMENT_ENV_CHECKLIST.md)                                                                 |
| Look up research                   | [research/README.md](research/README.md)                                                                                                                                 |
| Do marketing work                  | [marketing/START_HERE.md](marketing/START_HERE.md)                                                                                                                       |
| Write or move a doc                | [DOCUMENTATION_GUIDELINES.md](DOCUMENTATION_GUIDELINES.md)                                                                                                               |

Brain dump is not the core system. The brain-dump modal was retired on 2026-04-17
([decision](architecture/decisions/2026-04-17-deprecate-brain-dump.md)); capture now happens in
agentic chat.

## What's in each folder

- `architecture/` — cross-app design: chat, auth, notifications, ontology, ADRs in `decisions/`
- `specs/` — feature specs for built or planned work (tables, workspace, people layer, emoji, email campaigns, mobile)
- `plans/` — active plans only (finished phase plans are archived)
- `product/` — Project Review taxonomy and change-set contract, activation plan, project stewards
- `technical/` — engineering notes (API response exceptions, agent auth model, web search tooling)
- `testing/` — test guide, coverage matrix, test accounts, the agentic chat gate
- `integrations/` — Google, Stripe, Twilio, Libri, OpenClaw
- `features/` — cross-app feature specs (SMS event scheduling, activity feed)
- `operations/`, `privacy/`, `api/`, `migrations/` — runbooks, data inventory, API reference, schema plans
- `research/`, `brainstorms/`, `business/`, `marketing/`, `founder/` — research and business lanes
- `guides/`, `user-guide/`, `example-projects/`, `prompts/` — how-tos, user docs, seed projects, prompt material
- `blogs/`, `philosophy/`, `writing/`, `print/` — drafts and source material
- `archive/` — superseded docs, hidden from search (see below)

## Archived work and its summaries

Finished plans, dated audits and abandoned designs move to `docs/archive/<same path>`; the repo's
`.ignore` hides that folder from ripgrep. Each large cluster has a short summary beside the live
docs saying what was decided, what shipped and what's still true:

- [Agentic chat worker migration](architecture/AGENTIC_CHAT_WORKER_MIGRATION-SUMMARY.md) — the July–September 2026 move of chat turns onto the Railway worker
- [Agentic chat audits](architecture/AGENTIC_CHAT_AUDITS-SUMMARY.md) — September–October 2026 quality audits, gate repairs and investigations
- [Agent-first orchestration](architecture/AGENT_FIRST_ORCHESTRATION-SUMMARY.md) — the July 2026 orchestration research and evals
- [Specialists and Jev](architecture/SPECIALISTS_AND_JEV-SUMMARY.md) — September 2026 specialist, Jev and Project Review designs
- [Libri worker](integrations/libri/LIBRI_WORKER-SUMMARY.md) — the Libri worker phases
- [Technical reviews](technical/reviews/REVIEWS-SUMMARY.md) — Supabase fitness, code triage and other dated reviews
- [Archived specs](specs/SPECS-ARCHIVE-SUMMARY.md) — specs that were built, superseded or never built

The agentic chat harness audit ([AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08.md](technical/reviews/AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08.md))
stays in the live tree because code comments cite its finding IDs.

## Reference docs without another index

- ADRs: [notification preferences](architecture/decisions/ADR-001-user-level-notification-preferences.md),
  [timezones](architecture/decisions/ADR-002-timezone-centralization.md),
  [ontology `onto_` tables](architecture/decisions/ADR-003-ontology-schema-public-prefix.md),
  [project sharing](architecture/decisions/ADR-004-project-sharing-membership-actors.md),
  [document patch anchors](architecture/decisions/2026-08-26-document-patch-anchor-contract.md)
- Chat design references cited by code: [turn leases](architecture/AGENTIC_CHAT_TURN_LEASES_2026-09-23.md),
  [context finder](architecture/CONTEXT_FINDER_2026-09-22.md),
  [Jev global context](architecture/JEV_GLOBAL_CONTEXT_2026-09-23.md),
  [published specialist execution](architecture/PUBLISHED_SPECIALIST_EXECUTION_2026-09-20.md),
  [workflow v1 contract](architecture/agentic-chat-workflow-v1-contract.md),
  [threads in real chat](architecture/THREADS_IN_REAL_CHAT_2026-11-05.md)
- Other architecture: [notification tracking](architecture/NOTIFICATION_TRACKING_SYSTEM.md),
  [ontology data model analysis](architecture/ONTOLOGY_DATA_MODEL_ANALYSIS.md),
  [project hierarchy](architecture/PROJECT_HIERARCHY_2026-09-30.md),
  [Cycles data model](architecture/cycles-v0-data-model.md),
  [freshness radar](architecture/jev-freshness-radar-v1-plan.md),
  [native web search](architecture/native-web-search/BUILDOS_NATIVE_WEB_SEARCH_PLAN.md),
  [semantic discovery](architecture/semantic-discovery/README.md)
- Open specs: [contacts in chat memory](specs/USER_CONTACTS_AGENTIC_MEMORY_SPEC.md),
  [skill gallery](specs/USER_FIRST_SKILL_GALLERY_SPEC_2026-07-08.md),
  [project review loops scope](specs/PROJECT_REVIEW_LOOPS_SCOPE_2026-06-13.md),
  [knowledge graph and Jev plan](plans/buildos-knowledge-graph-and-jev_2026-11-16.md),
  [in-app activity feed](features/notifications/IN_APP_ACTIVITY_FEED_SPEC.md)
- Engineering notes: [API response exceptions](technical/api-response-exceptions.md),
  [project access and agent auth](technical/project-access-and-agent-auth-model.md),
  [project context shift](technical/implementation/PROJECT_CONTEXT_SHIFT_SPEC.md),
  [external agent auth flow](technical/implementation/BUILDOS_EXTERNAL_AGENT_AUTH_FLOW_SPEC.md),
  [OpenClaw external tool gateway](technical/implementation/OPENCLAW_BUILDOS_EXTERNAL_TOOL_GATEWAY_SPEC.md),
  [ontology search tool](technical/implementation/ONTOLOGY_SEARCH_TOOL_SPEC.md),
  [web search tooling](technical/web-search-tooling.md),
  [ontology images checklist](specs/ONTOLOGY_IMAGES_ENGINEERING_CHECKLIST.md),
  [SMS notification testing](testing/SMS_NOTIFICATION_TESTING_GUIDE.md)
