<!-- docs/architecture/AGENT_FIRST_ORCHESTRATION-SUMMARY.md -->

# Agent-first orchestration (July 2026): summary

**Status:** summary of archived docs, written 2026-11-30. Nothing here describes running code.

## What was decided

- July 2026 experiment: a separate "CEO/orchestrator plus specialist teams" runtime, built alongside agentic chat and judged against it as the control. It started from research into GBrain (what BuildOS should take from an "organizational brain").
- Phase A (routing gate) **closed 2026-07-26 as instrument-limited**. The 65/72 bar couldn't be reached by construction (3 of 13 labels were disputed). Best score: 61/72. The hypothesis was neither confirmed nor refuted, and Phase B was never authorized.
- Quality was to move to a three-lane open-brief cohort (v2 chat vs workflow lane vs one strong agent, ending in DJ blind-scoring), but **cohort 1 was never scored**. The corpus stalled on a DJ veto packet.
- Research conclusion (`research/SYNTHESIS.md`): the design choices hold up. Bounded specialists, typed artifacts instead of transcripts, a deterministic context builder, citations enforced in code, and decisions moved from the model into code all match published practice. The evaluation couldn't give a trustworthy verdict: the two lanes ran different models, the decision rule could pass by chance (~25%), and the routing gate was near-unreachable.

## What shipped

- No orchestrator. The test-only `packages/agent-orchestrator` and its phase-a/open-brief suites were deleted in the 2026-10-18 code triage. They were last present at `e16b39a3a`.
- Tier 1 breadth (2026-07-25) added e2e scenarios to the agentic chat harness, and their product findings were fixed in chat.

## What's still true

- Code still cites these docs by name. `OPEN_BRIEF_EVAL_METHODOLOGY.md` §6.1 (clarification policy) is cited by two scenarios under `apps/web/src/lib/tests/agentic-e2e/scenarios/`. `TIER_1_RESULTS_2026-07-25.md` is cited by `packages/agentic-chat-runtime/src/tools/entity-field-info.ts`.
- The design lessons carried into the single-engine chat: phases, a ledger, and a batch reviewer. See [AGENTIC_CHAT_ARCHITECTURE.md](./AGENTIC_CHAT_ARCHITECTURE.md).

## Where the detail lives

Folder: [docs/archive/docs/architecture/agent-first-orchestration/](../archive/docs/architecture/agent-first-orchestration/README.md)

- [PHASE_A_RESULTS.md](../archive/docs/architecture/agent-first-orchestration/PHASE_A_RESULTS.md): the recorded decision
- [research/SYNTHESIS.md](../archive/docs/architecture/agent-first-orchestration/research/SYNTHESIS.md): the 10-chapter research dossier and its bottom line
- [OPEN_BRIEF_EVAL_METHODOLOGY.md](../archive/docs/architecture/agent-first-orchestration/OPEN_BRIEF_EVAL_METHODOLOGY.md): the unrun quality instrument
- [TIER_1_RESULTS_2026-07-25.md](../archive/docs/architecture/agent-first-orchestration/TIER_1_RESULTS_2026-07-25.md): breadth findings
