# Code review map

[Review brief](README.md) · [Study](../../specs/CHAT_HILL_CLIMB_WRITER_LEARNINGS_2026-12-11.md) · [Verification](verification.md)

## Follow one turn

~~~mermaid
flowchart TD
  A[User message, focus and explicit skill] --> B[Web admission, history and account context]
  B --> C[Prepared artifact and available schemas]
  C --> D[Worker selects tools and checks write commission]
  J[Fixed Jev scores in replay] -.-> D
  D --> E[Luna acting pass]
  E -->|Read| F[Synthetic records and calendar]
  F --> E
  E -->|Write| G[Validate arguments and preview changes]
  G --> H[Separate reviewer call]
  H -->|Revise| E
  H -->|Approve| I[Simulated write and effect ledger]
  E -->|Answer| K[Final answer, receipt and record links]
  I --> K
  K --> L[Scenario assertions and selected Luna rubrics]
~~~

This is the Cedar replay. The writer harness stops after a single acting response per condition and injects a successful edit for the save case. Cedar exercises the worker loop, including follow-ups and reviews, against a controlled world.

## Writer work by failure mode

The section numbers refer to the original study. The list distinguishes local changes from proposed work that remains open.

| Study | What changed in the working tree | What to challenge |
| --- | --- | --- |
| 1 · Skill launch | [Web admission](../../../apps/web/src/lib/services/agentic-chat-v2/worker-turn-preparation.server.ts) permits an explicitly launched, tool-free playbook on the project creation surface and uses session launch metadata. The [worker preload path](../../../apps/web/src/lib/services/agentic-chat/tools/domains/skill-gate-preload.ts) restricts automatic selection to productivity playbooks. The [story skill](../../../apps/web/src/lib/services/agentic-chat/tools/skills/definitions/story_driven_content_craft/SKILL.md) puts what changed and why before the host. | A follow-up within the session is covered. A new chat in the same project, project-level skill storage, a visible switch and worker skill discovery remain open. Check other callers of the older skill gate. |
| 2 · Lost pasted text | [History composition](../../../apps/web/src/lib/services/agentic-chat-v2/history-composer.ts) considers the latest user message of at least 500 characters within the fetched window, 16 messages by default. It preserves up to 24,000 characters as a whole message, warns about omission or clipping, and avoids substituting an older draft for an oversized source. [Cache version 5](../../../apps/web/src/lib/services/agentic-chat-v2/prepared-prompt-cache.ts) invalidates earlier history projections. [Prewarm](../../../apps/web/src/routes/api/agent/v2/prewarm/+server.ts) uses the shared default. | The 4,749-character test passed. A long instruction can displace an older source. There is no durable working draft, retrieval outside the fetched window or automatic cross-chat continuation. |
| 3 · Unsupported details | The [prompt](../../../apps/web/src/lib/services/agentic-chat-lite/prompt/build-lite-prompt.ts), story skill and [mutation review](../../../apps/worker/src/workers/agentic-chat/provider/review/mutation-batch.ts) ask for source fidelity, separate people and events, preserved qualifications and no invented sequence. Prompt wording tightened after the last writer sample. | The same-model judge credited a false paraphrase. The newer [writer grader](../../../scripts/writer-replay-score.mjs) checks literal evidence for annotated facts. It does not protect production saves. Structured claim review, visible claim changes and a project fact list remain open. |
| 4 · False unfinished work | [Preview](../../../apps/worker/src/workers/agentic-chat/provider/document-edit-preview.ts) and [execution](../../../apps/worker/src/workers/agentic-chat/mutations/argument-normalizers.ts) share routing-field cleanup. [Contracts](../../../packages/agentic-chat-runtime/src/loop/turn-contract.ts) recognize field aliases such as `state_key`. The [ledger](../../../packages/agentic-chat-runtime/src/loop/write-ledger.ts) distinguishes task-document links, knowledge writes and document changes. [Turn state](../../../apps/worker/src/workers/agentic-chat/provider/turn-state.ts) can retain substantive answers beside confirmed changes. [Finalization](../../../apps/worker/src/workers/agentic-chat/turn/terminal-text-integrity.ts) avoids a second generic warning. | Inspect mixed-answer fallbacks for an unsupported claim of success. Checklist feasibility, localized server receipts, cross-turn database reconciliation after retries and the structured “Finish it” action remain open. No migration was applied. |
| 5 · Approve one section | Document edits now have better argument guidance and previews, detailed below. | A single-document approval switch, accept/discard controls, preserving headings on full paste and rich document import remain unimplemented in this effort. The replay exercises direct edits. |
| 6 · Chat continuity | In the project creation shell a pasted draft alone no longer instructs the actor to start a new project. It may answer directly and invite the user to continue in a named project. | The recheck expressed the invitation. It did not switch chats. Separate review sessions, raw run notes, empty chat shells and a structured existing-project action remain open. |
| 7–8 · Language and product facts | Instructions distinguish the user's language from the source language. Admission adds founder, billing switch and mounted email capability context. Calendar access requires confirmation. | The Portuguese answer kept the English quote but focused on a clipped line. The product answer interpreted “scripts” as code. Fixtures were clarified later. A central capability source, tighter connection checks, billing copy consistency and translated server text remain open. |
| 9 · Stale next steps | No changes to task closure, brief generation or return workflows. | Verify saved edits independently before inferring task completion. No post-change retention, re-paste rate or production scoreboard was measured. |
| 0 and 10 · Measurement | The [writer replay](../writer-replay.md) and [Cedar House comparison](../cedar-luna.md) are available. | The proposed weekly 14-metric scoreboard was not built. See the study for the observational baselines, privacy boundary and broader backlog. |

## Jev and available tools

The [selector](../../../apps/worker/src/workers/agentic-chat/provider/jev-tool-selector.ts) normally receives the current turn, recent history, focus and tool candidates. Relevance at 0.30 can admit a schema. Write commission uses 0.50 for both the current request and the mutation. Schema presence does not grant write permission. The change added document lookups alongside task reads for `create_task_document`. Thresholds were unchanged.

| Writer fixture | Available → kept | Consequence |
| --- | ---: | --- |
| New project | 4 → 4 | Selection skipped. Clarification and project, goal and task creation remain. |
| Global question or paste recall | 71 → 1 | With low scores only clarification remains. The source must already be present. |
| Project rewrite in chat | 83 → 1 | No read is available to repair lost prose in that condition. |
| Project save | 83 → 10 | Document update, supporting reads, proposal and clarification are available. |

Cedar uses a [per-case score map](../../../scripts/agentic/cedar-luna/world.cjs). On December 13 each side selected tools on 42 turns and skipped three project launches. The sum of selected schema characters fell 91.3% relative to the available schema characters on the selected turns. There were zero fallbacks. This measures what the code does given the supplied scores. It cannot tell us whether live Jev would recognize the request, omit a needed tool, or meet a latency target.

## Cedar-driven changes

- **Task simulator.** The original case 4 saved the new estimate but left a stale generated description and persisted a routing field. [Projection](../../../scripts/agentic/cedar-luna/reproject.cjs) used the real estimate and mirror helpers on saved snapshots. The December 13 simulator included the fix. Prior replies and their follow-up context remained historical.
- **Record links.** [Structured evidence](../../../packages/agentic-chat-runtime/src/loop/record-references.ts) and the [worker resolver](../../../apps/worker/src/workers/agentic-chat/provider/record-links.ts) check final inline Markdown links to project, task and document UUID routes. A unique owner can fix the project. A one-digit typo requires a unique matching label, project and kind. Ambiguity can leave plain text. Check same-title collisions, earlier prose-only links, streaming previews and unsupported URL forms. [Worker tests](../../../apps/worker/tests/agenticChatRecordLinks.test.ts) cover the bounded behavior.
- **Partial edits.** [Document schemas](../../../packages/agentic-chat-runtime/src/catalog/definitions/ontology-write.ts), the [opening override](../../../apps/worker/src/workers/agentic-chat/mutations/tool-catalog.ts) and [validation](../../../packages/agentic-chat-runtime/src/loop/tool-validation.ts) show how to combine targeted edits and section appends and reject incompatible body modes before review. The [shared preview](../../../packages/shared-agent-ops/src/ontology/document-edits.ts) compares displayed line endings consistently when an append terminates the old last line. Hashes, persisted bytes and Undo retain the original content. The simulator now uses the same change summary.
- **Calendar.** The [worker field mask](../../../apps/worker/src/workers/agentic-chat/tools/calendar-read-port.ts) requests transparency. [Model compaction](../../../packages/agentic-chat-runtime/src/loop/tool-payload-compaction.ts) and [stored evidence](../../../packages/agentic-chat-runtime/src/tools/tool-storage-projection.ts) retain the free signal. [Reads](../../../packages/agentic-chat-runtime/src/tools/calendar-reads.ts) include overlapping events and check truncation. The [slot calculator](../../../packages/agentic-chat-runtime/src/tools/calendar-availability.ts) uses busy intervals before display deduplication. It requires complete explicit unfiltered user coverage. It offers up to eight nonoverlapping alternatives. Buffer defaults to zero, applies around busy events, and stays within the checked window. Alternatives may touch. Review partial pages, failed accounts, DST boundaries, cancelled events, and conservative exclusions near the window edges.
- **Replay fidelity.** [Cedar admission and scoring](../../../apps/web/src/lib/services/agentic-chat-v2/cedar-replay.fixture.ts), [provider adapter](../../../scripts/agentic/cedar-luna/provider.cjs), [synthetic tools](../../../scripts/agentic/cedar-luna/world.cjs) and [runner](../../../scripts/agentic/cedar-luna/run.cjs) are separate layers. In particular, inspect the direct synthetic task reads against [normal shared dispatch](../../../packages/agentic-chat-runtime/src/tools/shared-read-dispatch.ts). The normal path projects scheduling instants into the reader's time zone before returning results.
