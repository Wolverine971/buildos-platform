<!-- docs/research/README.md -->

# Research

Start with the syntheses. Each one is short, says what's still true and what's outdated, and
links its originals.

## Syntheses (read these first)

| Doc                                                                           | Takeaway                                                                                          |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [Users and activation](SYNTHESIS-users-and-activation.md)                     | Day one works, nobody comes back: 9% ever stick, 0 payers. Real users are builders and operators. |
| [Market and competitors](SYNTHESIS-market-and-competitors.md)                 | The generic AI workspace is lab territory. Winners own a stream and run a proactive loop.         |
| [Business model and positioning](SYNTHESIS-business-model-and-positioning.md) | Six pitches, one price ($20), billing never turned on. App vs program pricing is the real fork.   |
| [Product bets](SYNTHESIS-product-bets.md)                                     | Plumbing bets shipped (MCP, reviews). Feed, templates and forking didn't. Digests go unused.      |
| [Thinking-tool philosophy](SYNTHESIS-thinking-tools-philosophy.md)            | Gentle slope, specific tools, show the mechanism. Proactive help must be precise.                 |
| [Agent engineering evals](SYNTHESIS-agent-engineering-evals.md)               | Jev ranks well once a replay tunes its cutoff. Latency is pass count, not dollars.                |

## Live research folders

These stay here because code, scripts or migrations cite them. They're runnable harnesses or
reference for shipped features. Each synthesis lists which ones it covers.

- Jev and agent evals: `jev-tool-selection-2026-09-18/`, `jev-context-ranker-2026-09-22/`,
  `jev-global-context-2026-09-23/`, `jev-page-tripwire-2026-11-22/`, `web-navigation-2026-09-22/`,
  `project-structure-search-eval-2026-09-29/`,
  `agentic-chat-session-spend-2026-09-25.md`, `write-review-reasons-2026-10.md`
- Shipped feature research: `task-entity-layer-2026-10-07.md`, `doc-task-consolidation-2026-10-03/`,
  `knowledge-shared-projects-2026-11-18.md`
- Chat hierarchy and shared projects (2026-12-04, under adversarial review):
  [`chat-hierarchy-and-shared-projects-2026-12-04/`](chat-hierarchy-and-shared-projects-2026-12-04/README.md)
- Chat hierarchy bench (2026-12-05, seven ways to give the chat its bearings, raced free and then
  paid, plus real chat cost and speed before the build shipped):
  [`chat-hierarchy-bench-2026-12-05/`](chat-hierarchy-bench-2026-12-05/README.md)
- [YouTube library](youtube-library/README.md): the live video, transcript and skill-draft pipeline
  used by `/youtube-to-skill` and `/skill-gap-audit`

## Originals

Superseded research is in `docs/archive/docs/research/`, `docs/archive/docs/research-library/`,
`docs/archive/docs/brainstorms/` and `docs/archive/docs/business/`. Ripgrep skips the archive
(root `.ignore`), so open those files only when a synthesis sends you there.

## Adding research

Write dated findings as `<topic>-YYYY-MM-DD.md`. When a topic gets a second or third doc, fold it
into the matching synthesis and archive the originals.
