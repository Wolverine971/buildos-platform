<!-- docs/research/SYNTHESIS-product-bets.md -->

# Synthesis: Product bets, what shipped and what didn't

**As of:** 2026-11-30 · **Covers:** the May–June 2026 brainstorms and the Jun–Nov 2026 product design research
(feed, cross-agent context, canvas, forking, project loops, project evolution, pulse, inbox freshness,
knowledge graph sharing, MCP permissions). Originals are linked at the bottom.

## The one-line version

Bets that reused existing plumbing (MCP, worker jobs) shipped. Bets that needed a new surface
_and_ an audience (the feed, templates, forking, the marketplace) didn't get built. The shipped
proactive pieces mostly go unused.

## What we learned

**Brainstorms, May–June 2026**

| Bet                                     | Core idea                                                                                     | Outcome                                                                                     |
| --------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Agent Feed + "10x" brief (05-11, 05-12) | President's-Daily-Brief feed of cards: decisions needed, moving, quiet. Named "Briefer" agent | **Not built.** Echoed by /today, the brief stack card and the /inbox decide view            |
| Feed curation playbook (05-13)          | "The curator is the product." The risk is agents posting noise                                | **Moot** (no feed), but the worry came true elsewhere: 2 of 217 suggestions applied         |
| Cross-agent context layer (05-13)       | Other agents (Cursor, Claude, ChatGPT) read and write project context                         | **Shipped.** `/mcp/buildos`, OAuth grants, agent-call API. The "Librarian" name wasn't used |
| Agent host story (05-21)                | BuildOS as "GitHub for agents": a persistent project layer, scoped permissions                | **Partly shipped** (MCP, grants, agent runs). Multi-agent coordination not built            |
| Agentic chat domain layer (05-12)       | Detect subject domains ("grow my YouTube") and route skills to them                           | **Partly shipped.** Domain sensing, research queue, admin promote                           |
| Canvas strategy (05-21)                 | 7 primitives, scaffold templates, forking marketplace, "AI faker" creators                    | **Mostly dropped.** The primitives exist. No templates or marketplace                       |
| First 60 seconds (05-21)                | One input box, a scaffolded project in a minute                                               | **Mostly shipped** through chat (~2.5 min to first project). Wasn't the bottleneck          |
| Project forking (05-21)                 | GitHub-style fork of public projects                                                          | **Not built**                                                                               |
| Project loops (06-12)                   | Bounded worker pass proposes changes for the user to approve                                  | **Shipped and grew** into Project Review, the AI inbox and the Complete Project Audit       |

**Design research, Jun–Nov 2026**

- **Suggestion families (06-25):**
    - Four families: knowledge hygiene, work integrity, direction and drift, complete audit.
    - The audit is a durable report packet, not a pile of suggestions.
    - **Shipped** as the Complete Project Audit.
- **AI inbox freshness (07-18):**
    - Generating a suggestion must not create an inbox item.
    - Admission limits: at most 3 attention packets globally and 3 decisions per project. The badge counts packets, not rows.
    - **Shipped.**
- **Project pulse (09-27):**
    - Replace the scattered loops, end-of-day jobs, audits and stewards with one debounced per-project reconciler. It fires at weight ≥4, after 15 min quiet, at most 2 h wait.
    - What it found:
        - Chat and agent writes bypass review triggers, and they make most writes (295 agent vs 128 app ledger rows in 30 days).
        - `project_review_signals` had 1 row ever.
        - 44% of loop runs had nothing new.
    - **Not built.**
- **Project evolution (09-29):**
    - Duplicates come from a missing "same business, next chapter" action. The fix is reversible fold, move and nest with undo.
    - **Shipped** as project hierarchy (see `docs/architecture/PROJECT_HIERARCHY_2026-09-30.md`). The fold and unfold functions exist but nothing calls them.
- **MCP permission requests (09-30):**
    - Standard OAuth step-up plus a BuildOS request record. The approval options are "apply once" and "always allow in this project."
    - **Shipped.**
- **Live, still-referenced design docs** (code or migrations cite them, so they stay in `docs/research/`):
    - [Task entity layer](task-entity-layer-2026-10-07.md): people, orgs and places pulled from tasks, quote-required. **Shipped.**
    - [Doc/task consolidation](doc-task-consolidation-2026-10-03/README.md): merge facts, not documents, with a per-fact ledger. Built, and the paid battery is pending.
    - [Knowledge in shared projects](knowledge-shared-projects-2026-11-18.md): private graph per person, read-only shared public facts. 5 decisions are open for DJ.

## Still true vs outdated

| Claim                                                     | Status                                                                                               |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Reusing MCP and worker plumbing is the fast path          | **True.** It's the clearest pattern.                                                                 |
| A feed or brief is the front door                         | **Outdated / disproven.** 0 brief opens from non-DJ users.                                           |
| Templates, forking and a creator marketplace drive growth | **Dropped.** No audience to fork from.                                                               |
| The curator (precision) is the product                    | **True,** and our data proves it.                                                                    |
| Pulse reconciler: one trigger instead of many clocks      | **Still a good proposal**, unbuilt. The gap it found (agent writes skip review) likely still exists. |
| Brain-dump language in brainstorms                        | **Outdated.**                                                                                        |

## What it means for BuildOS now

- **For the coordination direction, reuse what's built:**
    - Project hierarchy (group, then sub-projects).
    - Members and invites.
    - The AI inbox admission rules (cap the asks).
    - Task entities (who's named).
    - MCP (outside agents report in).
- **The owned-commitment object is new.** Nothing in these bets models "X owes Y by date Z."
- **Build the chase, not another digest.** Every digest-style surface (feed, brief, suggestions) underperformed.
- **Pulse's finding matters if commitments are tracked from chat or agent writes.** Those writes currently skip review triggers.

## Open questions

- Is an owned commitment a new entity, or a task with owner + counterparty + due date + "chase" state?
- Does an SOP become a project template, which is the one useful bit of the dropped canvas and template idea?
- Should the pulse reconciler be the engine that chases commitments?

## Sources

- Brainstorms: [Agent feed](../archive/docs/brainstorms/2026-05-11-buildos-agent-feed-brainstorm.md) · [Feed 10x vision](../archive/docs/brainstorms/2026-05-12-buildos-feed-10x-vision.md) · [Agentic chat domain layer](../archive/docs/brainstorms/2026-05-12-agentic-chat-domain-layer.md) · [Cross-agent context layer](../archive/docs/brainstorms/2026-05-13-cross-agent-context-layer.md) · [Feed + context handoff](../archive/docs/brainstorms/2026-05-13-feed-and-context-layer-handoff.md) · [Feed curation playbook](../archive/docs/brainstorms/2026-05-13-feed-curation-playbook.md) · [Agent host story](../archive/docs/brainstorms/2026-05-21-agent-host-story.md) · [Canvas strategy](../archive/docs/brainstorms/2026-05-21-buildos-canvas-strategy-and-phased-plan.md) · [First 60 seconds](../archive/docs/brainstorms/2026-05-21-first-60-seconds-design.md) · [Project forking](../archive/docs/brainstorms/2026-05-21-project-forking-spec.md) · [Project loops](../archive/docs/brainstorms/2026-06-12-project-loops-brainstorm.md)
- Design research: [Suggestion families](../archive/docs/research/project-review-loop-audit-suggestion-families-2026-06-25.md) · [AI inbox freshness](../archive/docs/research/ai-inbox-freshness-brief-2026-07-18.md) · [Project pulse](../archive/docs/research/project-pulse-unification-2026-09-27.md) · [Project evolution](../archive/docs/research/project-evolution-and-workspace-organization-2026-09-29.md) · [MCP permission requests](../archive/docs/research/buildos-mcp-permission-requests-2026-09-30.md)
- Live: [Faker recruitment strategy](../brainstorms/2026-05-21-faker-recruitment-strategy.md) (creator-outreach tracker, cited by the marketing skill)
