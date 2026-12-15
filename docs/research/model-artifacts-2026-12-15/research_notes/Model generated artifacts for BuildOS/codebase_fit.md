# Codebase fit: where model-generated artifacts would plug into BuildOS

Read-only investigation of `/Users/djwayne/buildos-platform` on 2026-12-15. Every finding cites `path:line` (repo-relative). Nothing was run: no tests, builds, queries or model calls. Line numbers are from the working tree as read (it may hold uncommitted changes from other sessions).

## 1. Which model does the chat use, and what are its output limits?

### Takeaway
The chat's acting model is DeepSeek V4.1 Flash through OpenRouter, streamed, with tool calling, capped at 12,000 completion tokens per pass (shared by hidden reasoning, text and tool arguments) and 64 KiB per tool-call argument string. A full HTML page written as a tool argument by the acting model does not fit comfortably inside those caps.

### Cited Findings
- The acting model is the required env var `AGENTIC_CHAT_OPENROUTER_MODEL`; the worker refuses to start without it. `apps/worker/src/workers/agentic-chat/host/config.ts:550-554`
- Production value documented as `deepseek/deepseek-v4.1-flash`. `apps/worker/docs/deployment/RAILWAY_DEPLOYMENT.md:104`; a code comment says "Production chat acts on V4.1 Flash". `apps/worker/src/workers/agentic-chat/host/config.ts:67-69`
- A December snapshot `deepseek/deepseek-v4.1-flash-1214` exists; when it is the primary, the September `deepseek/deepseek-v4.1-flash` becomes the automatic fallback. `packages/smart-llm/src/model-config.ts:16-21`, `apps/worker/src/workers/agentic-chat/host/config.ts:553-559`, `apps/worker/.env.example:210-211`
- Fallback models: at most three, from `AGENTIC_CHAT_OPENROUTER_FALLBACK_MODELS`. `apps/worker/src/workers/agentic-chat/host/config.ts:604-622`
- Provider routing for V4.1: `sort: 'throughput'`, fallbacks allowed, ignoring azure, morph, modal (and parasail on the September snapshot). `apps/worker/src/workers/agentic-chat/host/config.ts:107-117,143-149`
- Every request requires zero-data-retention hosts. `apps/worker/src/workers/agentic-chat/host/config.ts:60-64`, `apps/worker/src/workers/agentic-chat/provider/openrouter/validation.ts:101-107`
- Catalog price for V4.1 Flash: $0.30 per million input, $1.20 per million output; December snapshot $0.29 / $1.20; older V4 Flash $0.098 / $0.196. `packages/smart-llm/src/model-config.ts:122-126,196-202,307-314`
- Output cap: `ACTING_OUTPUT_TOKENS = 12_000`. `apps/worker/src/workers/agentic-chat/provider/output-budget.ts:11`. The client accepts 1 to 32,768. `apps/worker/src/workers/agentic-chat/provider/openrouter-client.ts:165-170`
- The 12,000 is "shared by reasoning, text, and tool arguments", and the model is told to propose at most 8 mutations per stage. `apps/worker/src/workers/agentic-chat/provider/output-budget.ts:12,93-95`
- DeepSeek ignores `reasoning.effort` and `reasoning.max_tokens`; "the only lever is room". `apps/worker/src/workers/agentic-chat/provider/openrouter-client.ts:112-117`. A pass is cut off at 9,000 reasoning tokens. `apps/worker/src/workers/agentic-chat/provider/openrouter/watchdog.ts:22-27`
- Streaming is always on (`stream: true`, usage included). `apps/worker/src/workers/agentic-chat/provider/openrouter/open-route.ts:387-388,400-401`
- Tool calling is the main channel. Tool-call argument text over 64 KiB is a permanent error (`provider_tool_arguments_too_large`). `apps/worker/src/workers/agentic-chat/provider/stream-tool-calls.ts:99-102`. At most 40 tool calls per round. `apps/worker/src/workers/agentic-chat/provider/stream-tool-calls.ts:19`
- Tool arguments are parsed with strict `JSON.parse`; there is no JSON-repair library. A parse failure at end of input, or finish reason `length`, is classed as truncation (retryable); a stray token mid-object is a permanent model defect. `apps/worker/src/workers/agentic-chat/provider/stream-tool-calls.ts:135-170,195-232,304`
- After an output-budget exhaustion "none of its calls executed" and the pass is retried with a "emit only the next stage" instruction. `apps/worker/src/workers/agentic-chat/provider/provider-pass.ts:211`
- Buffers: 256 KiB SSE buffer, 512 KiB buffered pass. `apps/worker/src/workers/agentic-chat/provider/openrouter-client.ts:119`, `apps/worker/src/workers/agentic-chat/provider/provider-pass.ts:31`
- Temperature 0.7 by default. `apps/worker/src/workers/agentic-chat/provider/openrouter-client.ts:118`
- Turn budgets: 16 tool rounds, 40 tool calls, 4 concurrent reads, 300 s provider budget. `apps/worker/src/workers/agentic-chat/turn/executor-contracts.ts:41-50`; 360 s hard cap. `docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:110-112`
- Concurrency: the chat consumer runs one job type with default concurrency 1. `docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:102-103`
- "Model choice lives in code... Don't pin models with env vars to fix a run. A pin drops the fallbacks." `docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:213-216`
- General-purpose model routing outside the chat loop: `SmartLLMService` with `getJSONResponse`, `generateText`, `generateTextDetailed`, `streamText`. `packages/smart-llm/src/smart-llm-service.ts:1854-1888,2362`; lanes in `JSON_PROFILE_MODELS` / `TEXT_PROFILE_MODELS`. `packages/smart-llm/src/model-config.ts:1129-1144`

### Inferences
- A 12,000-token pass costs at most about $0.0144 of output at $1.20 per million (12,000 x 1.20 / 1,000,000). An artifact is cheap per generation; the binding limit is size and reliability, not price.
- A 30 to 60 KB HTML page is roughly 8,000 to 16,000 tokens before JSON escaping, so it competes with hidden reasoning inside 12,000 tokens and can exceed the 64 KiB argument limit. Writing the page inside a chat tool argument is the fragile path.
- Refactors in `provider/` "must keep the request JSON, prompt text, tool order, hashes identical" (`docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:226-228`), so raising the acting cap for artifacts is an app-wide change, not a local one.

### Gaps
- The live Railway value of `AGENTIC_CHAT_OPENROUTER_MODEL` (September vs December snapshot) is not readable from the repo; env files were not opened.
- No measurement of how well V4.1 Flash writes long HTML. The only in-repo evidence on long structured output is the document drafter note in section 2.

## 2. How do approve-first chat cards work today (closest pattern to `create_artifact`)?

### Takeaway
There is a complete "proposal card" rail: a read-kind tool returns a card envelope, the card id is the tool-execution row id, the browser renders it under the reply, and the click posts back only the card id and a choice. One card kind, `propose_document_changes`, already uses a separate small model call per document so the chat model never writes or holds the long text. That is the direct precedent for artifact generation.

### Cited Findings
- Rail design: "A propose_* read tool returns a card envelope as its result. The card id is that `chat_tool_executions` row id... so no migration and no second identity." `packages/shared-agent-ops/src/chat-cards/proposal-card.ts:3-15`
- Seven card kinds registered. `packages/shared-agent-ops/src/chat-cards/proposal-card.ts:38-51,157-165`. "A kind not listed here cannot be parsed, rendered or resolved." `:156`
- Envelope fields: `client_action` (what the browser renders), `model_view` (what the model sees, "client_action never reaches it"), `card_resolution`, `card_undo`, and `card_details` for text too large for the card. `packages/shared-agent-ops/src/chat-cards/proposal-card.ts:91-110`
- Each kind supplies one spec: tool name, TTLs, choices, payload and receipt parsers, digest, model view, wording. `packages/shared-agent-ops/src/chat-cards/proposal-card.ts:126-151`
- TTLs: 24 h to decide, 7 d to undo. `packages/shared-agent-ops/src/chat-cards/card-fields.ts:9-11`
- Tool definitions live in the runtime catalog. `packages/agentic-chat-runtime/src/catalog/definitions/proposals.ts:18,22,58,79,102,170`
- Proposal tools are registered as reads, never writes: `propose_document_tree: { op: 'onto.document.tree.propose', kind: 'read' }`. `packages/agentic-chat-runtime/src/catalog/registry.ts:95-96`; worker op map `apps/worker/src/workers/agentic-chat/provider/tool-surface.ts:353-354`
- Surface membership (project chats only for the two document cards). `packages/agentic-chat-runtime/src/catalog/surfaces.ts:256-261`; tool-selection summaries for Jev. `packages/agentic-chat-runtime/src/catalog/metadata.ts:338-389`; companion-tool rules. `apps/worker/src/workers/agentic-chat/provider/jev-tool-selector.ts:138-158`
- Worker dispatch: one shared read dispatch table. `packages/agentic-chat-runtime/src/tools/shared-read-dispatch.ts:125-135`
- The worker hands the tool its card identity (`proposal.toolExecutionId`, session, turn). `apps/worker/src/workers/agentic-chat/tools/execution-adapter.ts:700-712`
- `propose_document_changes`: "the chat model only names the documents and what each is checked against, and this tool drafts every document on its own... The chat model gets one line per document back, never the bodies." `packages/agentic-chat-runtime/src/tools/document-changes-proposal.ts:3-10`
- Drafter is a separate model call through SmartLLM: GPT-6 Luna, 14,000 max tokens, 60 s timeout, hidden reasoning off, logged as `agentic_chat_document_draft` against the chat turn. `apps/worker/src/workers/agentic-chat/tools/document-drafter-port.ts:27-46,96-113`
- Why Luna, not Flash, drafts: "On seven real questionnaires the Flash drafts came back unchanged for five; on made-up sheets with known answers Flash got 9 of 38 wrong and Luna 1 of 20." Long hidden reasoning "stalled the Dec 3 questionnaire chat (9,000 reasoning tokens, no output, twice)". `apps/worker/src/workers/agentic-chat/tools/document-drafter-port.ts:10-17`
- Drafter prompt and answer parsing are host-neutral in the runtime package; the host only supplies "one JSON completion". `packages/agentic-chat-runtime/src/tools/document-drafter.ts:1-12,46-54`
- Up to 8 drafts in flight, 2 attempts each. `packages/agentic-chat-runtime/src/tools/document-changes-proposal.ts:71-73`. Tool deadline 180 s (ordinary reads 30 s, web research 60 s). `apps/worker/src/workers/agentic-chat/tools/execution-adapter.ts:163-170`
- Size limits of that card: 40,000 chars per document body, card JSON 56,000 bytes ("Under the stream's 64 KiB entry budget"), details 400,000 bytes ("The host's tool result limit is 480 KiB"). `packages/shared-agent-ops/src/chat-cards/document-changes-card.ts:49-71`; `MAX_RESULT_BYTES = 480 * 1024`. `apps/worker/src/workers/agentic-chat/tools/execution-adapter.ts:154`
- Stream budgets: 160 KiB per durable event, 16 KiB per tool entry, 64 KiB for an entry carrying a ready card, 192 KiB whole projection. `apps/worker/src/workers/agentic-chat/stream/stream-payload-budget.ts:29-39,229-239`
- Large text is fetched on demand: `GET /api/chat/proposal-cards/[id]/details?session_id=`. `apps/web/src/routes/api/chat/proposal-cards/[id]/details/+server.ts:1-9`
- Click: `POST /api/chat/proposal-cards/[id]` with `{ choice, session_id, seen_digest?, skip_keys? }`; "never what to change: that comes from the card row". `apps/web/src/routes/api/chat/proposal-cards/[id]/+server.ts:1-10,26-58`. Also `/preview`, `/undo`, `/undo-preview` routes in the same folder.
- Resolver rules: load row by id and session, envelope must parse and match the row, turn must belong to the signed-in user and be finished, TTL check, then the kind handler re-checks under the user's own authority. `apps/web/src/lib/server/proposal-cards/proposal-card.service.ts:8-25`
- Web handler registry, one handler per kind. `apps/web/src/lib/server/proposal-cards/registry.ts:17-25`
- Rendering (web): `ProposalCard.svelte` mounted from the message list. `apps/web/src/lib/components/agent/AgentMessageList.svelte:31,1027`; per-kind bodies `DocumentTreeProposalBody.svelte` and `DocumentChangesProposalBody.svelte`. `apps/web/src/lib/components/agent/ProposalCard.svelte:54-55,524-526`; envelope extraction from tool results. `apps/web/src/lib/components/agent/proposal-cards.ts:96-105`
- Storage: the card is the `result` JSON of a `chat_tool_executions` row (columns `arguments`, `result`, `tool_name`, `session_id`, `turn_run_id`). `packages/shared-types/src/database.types.ts:9078-9103`; outcomes are rows in `chat_turn_effects`, mirrored onto the tool row. `packages/shared-agent-ops/src/chat-cards/proposal-card.ts:13-15`

### Inferences
- A `create_artifact` tool fits this rail as a read-kind tool whose handler calls a dedicated "artifact writer" model port (same shape as `DocumentDrafterPortV1`), returns a small card (title, summary, size, a pointer), and keeps the HTML out of the chat model's context and out of the stream.
- The HTML itself (often over 56 KB) should not ride in the card envelope or the Realtime stream; the `card_details` pattern (stored beside the card, fetched by id) or a separate table/storage object fits better.
- Adding a card kind touches: the shared spec file and registry, the catalog definition, registry, surfaces, metadata, taxonomy, the worker op map, the shared read dispatch, the web handler registry, a Svelte body component, and the mobile kind list (`apps/mobile/src/lib/chat/proposals.ts:30-38`).

### Gaps
- Not traced: exact handler code for the document-tree click (`apps/web/src/lib/server/proposal-cards/document-tree.handler.ts`) beyond its registration.
- An artifact is not obviously "approve first" (nothing in the project changes when a page is generated). Whether it should be a proposal card or a plain result card is a design choice the code does not settle.

## 3. How are tools registered and gated, and where would on/off switches live?

### Takeaway
Three switch mechanisms exist: deploy-wide env flags (the main one for chat tools), a per-user `feature_flags` table with an admin page, and an opt-out variant of that table checked in SQL. Chat tool gating follows a fixed pattern: the worker knows the tool always, the web decides whether to mount it.

### Cited Findings
- Tool surface depends only on chat context: `global`, `project`, `project_create`. `packages/agentic-chat-runtime/src/catalog/surfaces.ts:31-38`
- Reach tools pattern: "The catalog reads no environment: the web reads AGENTIC_CHAT_REACH_TOOLS_ENABLED where it picks a turn's surface (prepare and prewarm, through the same scaffold config, so prepared prompts agree)." `packages/agentic-chat-runtime/src/catalog/surfaces.ts:335-337,349,378-380`
- Web reads the flag in one place. `apps/web/src/lib/services/agentic-chat-v2/scaffold-variant.ts:26-32,133-140`; default off. `apps/web/.env.example:238`
- Deploy order rule: "The worker knows both tools either way, so deploy the worker first." `docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:25-29`
- The input artifact freezes the tool surface per turn and "the worker decodes the frozen tool surface and fails closed". `docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:185-186`
- Worker env flags parsed with strict booleans at startup: `AGENT_CHAT_LIVE_VISION_ENABLED`, `PRIVATE_ENABLE_CONSUMPTION_BILLING_GATE`, `AGENTIC_CHAT_DOCUMENT_READ_TOOLS_ENABLED`, `AGENTIC_CHAT_CONTEXT_FINDER_ENABLED`, `AGENTIC_CHAT_PUBLISHED_SPECIALISTS_ENABLED`, and others. `apps/worker/src/workers/agentic-chat/host/config.ts:234-306`
- Retired switches are deliberately no longer read; "Each one's 'on' behavior is now the only one." `apps/worker/src/workers/agentic-chat/host/config.ts:285-293`
- Other web env switches follow `*_ENABLED=false` in the example file, e.g. `PRIVATE_DEEP_RESEARCH_ENABLED`. `apps/web/.env.example:119,175,228-238`
- Per-user database flags: table `feature_flags` (`user_id`, `feature_name`, `enabled`). `packages/shared-types/src/feature-flags.types.ts:3-21`, `packages/shared-types/src/database.types.ts:14094`
- Helper: `isFeatureEnabled(supabase, userId, featureName)`; missing row means off. `apps/web/src/lib/utils/feature-flags.ts:21-47`; keys listed in `FEATURE_KEYS`. `:9-16`
- Admin UI to toggle per user: `/admin/feature-flags`. `apps/web/src/routes/admin/feature-flags/+page.server.ts:8,48-80`
- Opt-out variant (on for everyone unless the row says `enabled = false`), decided by one SQL function the worker also calls. `supabase/migrations/20261204170000_link_filer_for_everyone.sql:18-34`
- Email tools show per-user mounting by account state: the Gmail read group is appended "for users with an active `user_email_connections` row". `packages/agentic-chat-runtime/src/catalog/surfaces.ts:283-287`

### Inferences
- "Every capability behind its own switch" maps cleanly onto: one env flag per capability on the web (mount the tool, show the button, enable the export route), with the worker shipping the handlers unconditionally. Per-user beta gating can use `feature_flags` with new `FeatureName` values, checked during turn preparation the way email connection state is.
- Because prepared prompts are hashed, a flag must be read in the same scaffold config for prepare and prewarm, or prewarmed prompts will miss.

### Gaps
- No per-project or per-workspace flag table was found; `agent-settings` exists as a project route (`apps/web/src/routes/api/onto/projects/[id]/agent-settings`) but was not read.
- No runtime (no-redeploy) kill switch for a chat tool was found; env flags need a redeploy or restart.

## 4. What do the turn contract, reviewer and repair machinery do, and would long HTML pass through a reviewer?

### Takeaway
Only durable writes are reviewed. A read-kind tool (the card rail) never reaches the reviewer. If an artifact were saved by the chat model through `create_onto_document`, a single resolved call would go direct, but any reviewed batch would send the full HTML text to a second paid model as input.

### Cited Findings
- "There is no turn supervisor, no `declare_turn_contract` gate and no contract lane (deleted 2026-10-18). The context-gathering ledger, validation repair, the batch reviewer and `request_turn_clarification` cover those jobs." `docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:192-194`
- `turn-contract.ts` still exports control tool names and action vocabulary. `packages/agentic-chat-runtime/src/loop/turn-contract.ts:1-25,52-60`
- Direct-write floor: at most 3 ordinary mutations per batch go direct. `apps/worker/src/workers/agentic-chat/provider/write-routing.ts:9`. Reasons a batch is withheld include `mixed_tool_batch`, `mutation_count_exceeded`, `source_fidelity_requires_review`, `operation_requires_contract`, `ordered_or_dependent_batch`, `external_content_requires_review`. `apps/worker/src/workers/agentic-chat/provider/write-routing.ts:88-95,132-240`
- After a turn has read externally authored content (email, web page) the direct lane closes for the rest of the turn. `apps/worker/src/workers/agentic-chat/provider/write-routing.ts:122-126,239`
- `create_onto_document` and `update_onto_document` are `directWriteClass: 'ordinary'`; `content` is a reviewed argument. `apps/worker/src/workers/agentic-chat/mutations/tool-catalog.ts:218,246-256,262,298`
- The reviewer "shows the reviewer the calls themselves, names and exact arguments". `apps/worker/src/workers/agentic-chat/provider/review/mutation-batch.ts:3-10`
- Reviewer model: `openai/gpt-6-luna` by default, Azure only, about $0.0011 per production review, max 4,000 output tokens, 45 s timeout; it must differ from the acting model or the worker refuses to start. `apps/worker/src/workers/agentic-chat/host/bootstrap.ts:860-868,876-884,896-948`
- At most 8 review passes per turn. `apps/worker/src/workers/agentic-chat/provider/turn-state.ts:145`
- Document edits are shown to the reviewer as previews with 300-char lines. `apps/worker/src/workers/agentic-chat/provider/document-edit-preview.ts:137-140`
- Durable-text validation rejects tool-call markup (`<parameter>`, `<tool_call>`, `<function>`, `<arguments>` tags) inside `create_onto_*` / `update_onto_*` arguments. `packages/agentic-chat-runtime/src/loop/durable-text-validation.ts:15-41`
- Tool results returned to the model are compacted: 6,000 chars default, 16,000 for a document, 24,000 for a tree. `packages/agentic-chat-runtime/src/loop/tool-payload-compaction.ts:27,44,56`

### Inferences
- HTML that legitimately contains tags such as `<function>` or `<arguments>` (unlikely but possible in an explainer about code) would trip durable-text validation if stored through the ontology write tools. A dedicated artifact store avoids that.
- If artifact creation stays a read-kind tool with a card, the reviewer cost is zero and the write-routing code is untouched. If a later "save this artifact into the project" step is a click, it runs in the web app under the user's session, like other cards.
- Tool results are compacted to about 6,000 chars before the model sees them, so "talk about the artifact and tweak it" cannot rely on the chat model re-reading the full HTML through an ordinary read; it needs a targeted read (outline, section, or data model) or a second writer call that receives the HTML directly.

### Gaps
- `repair-instructions.ts` and `provider/repair-policy.ts` were only skimmed (headers); the exact repair loop for an invalid tool call was not traced.

## 5. How are documents stored, versioned and rendered?

### Takeaway
Documents are Markdown text in `onto_documents.content`, with a real version history (`onto_document_versions`, inline snapshots, restore, compare UI). The Markdown renderer strips scripts, styles and iframes, so an HTML artifact cannot be a normal document body, but the versioning service and UI are reusable patterns.

### Cited Findings
- `onto_documents` columns: `content` (text), `content_hash`, `props` (JSON), `type_key`, `state_key`, `outline`, `digest`, `children`, `project_id`. `packages/shared-types/src/database.types.ts:18688-18708`
- Body format is Markdown: "Markdown body stored verbatim." `packages/agentic-chat-runtime/src/catalog/definitions/ontology-write.ts:329-333,605-609`
- Type keys in use include `document.default`, `document.table`, `document.context.project`, `document.note`, `document.knowledge.research`, `document.task.scratch`, `document.context.thinking_log` (grep of `packages/shared-agent-ops/src` and `packages/agentic-chat-runtime/src/catalog`). Table type check `isTableTypeKey` is used in reader components. `apps/web/src/lib/components/projects/desktop/DesktopReader.svelte`, `apps/web/src/lib/components/ontology/DocumentModal.svelte`
- Versions table: `document_id`, `number`, `props`, `storage_uri`, `created_by`. `packages/shared-types/src/database.types.ts:18646-18656`
- Version snapshots are stored inline (`INLINE_STORAGE_URI = 'inline://document-snapshot'`), edits from the same actor merge inside a 60-minute window, props hold `snapshot`, `snapshot_hash`, `change_source`, `restore_of_version`. `packages/shared-agent-ops/src/ontology/versioning.service.ts:9-37`
- One guarded write path updates the head (compare-and-swap on `updated_at`) then records the version. `packages/shared-agent-ops/src/ontology/document-write.service.ts:45-52`
- Version API: `apps/web/src/routes/api/onto/documents/[id]/versions/+server.ts`, `.../versions/[number]/+server.ts`, `.../versions/[number]/restore/+server.ts`. UI: `apps/web/src/lib/components/ontology/DocumentVersionHistoryPanel.svelte`, `DocumentVersionRestoreModal.svelte`, `DocumentComparisonView.svelte`, `DocumentSplitDiffView.svelte`.
- Edit tools on documents already support targeted edits (`edits` with `old_text`/`new_text`, `section_edits` with replace/delete/append/prepend/move). `packages/agentic-chat-runtime/src/catalog/definitions/ontology-write.ts:1362-1460`
- Rendering: `marked` then one sanitizer policy enforced by two engines (sanitize-html on the server, DOMPurify in the browser). `apps/web/src/lib/utils/markdown.ts:1-31`, `apps/web/src/lib/utils/html-sanitizer/policy.ts:1-15`. Allowed tags are headings, lists, tables, links, images, code; no script, style or iframe. `apps/web/src/lib/utils/markdown.ts:30-59`
- Editor dependencies: Tiptap and CodeMirror (with `lang-html`, `lang-css`, `lang-javascript` present as direct dependencies). `apps/web/package.json:147-157,165-167`; the HTML/CSS/JS language packs have no direct import in web. `docs/testing/AGENT_GOTCHAS.md:331-333`
- Shared pages cap a document at 500,000 chars. `apps/web/src/lib/server/document-share.service.ts:95`

### Inferences
- Two storage shapes are plausible and both have precedent: (a) a new document type (for example `document.artifact`) whose HTML lives in `content` and so inherits versions, tree placement, sharing rows and search; or (b) a separate artifacts table with its own versions. Shape (a) reuses the most but every Markdown consumer (renderer, outline extraction, search vector, context finder packets, daily brief, chat reads, MCP reads) would see raw HTML unless it branches on `type_key`, the way tables already branch with `isTableTypeKey`.
- The "tweak later" feature maps onto the existing `edits` (find and replace) shape, which avoids regenerating the whole page for a small change.

### Gaps
- No database size constraint on `onto_documents.content` was checked.
- How many code paths read `content` without checking `type_key` was not counted; that count decides the real cost of shape (a).

## 6. How does sharing work today?

### Takeaway
Three sharing systems exist, all served from the main origin `build-os.com`: per-document share links with levels and invited people (`/d/<token>`), published public pages (`/p/<slug>`, with content moderation), and shared chat snapshots (`/share/<token>`). None serves user-authored active content; all render sanitized Markdown.

### Cited Findings
- Document shares: Share window with invite by email at view/comment/edit, "Anyone with the link" (off, view, comment), nested pages, access requests. `apps/web/src/lib/server/document-share.service.ts:3-11`
- Tables `onto_document_shares` (`document_id`, `token_hash`, `link_access`, `include_children`), `onto_document_share_people` (`email`, `access`, `user_id`, opened/emailed timestamps), `onto_document_share_requests`. `packages/shared-types/src/database.types.ts:18473-18486,18541,18597-18606`; migrations `supabase/migrations/20261207180000_document_shares.sql:36-48`, `supabase/migrations/20261207230000_document_share_levels.sql`
- "The three tables have no client access." Every function proves who is asking, then uses the service role. `apps/web/src/lib/server/document-share.service.ts:13-16`
- Token: 32 base64url chars (192 bits), derived by HMAC-SHA256 from the share row id with a server secret; only `sha256(token)` is stored. `apps/web/src/lib/server/document-share.service.ts:18-22,84-86,114-125`
- Secret: `PRIVATE_DOCUMENT_SHARE_SECRET`, falling back to the service key. `apps/web/src/lib/server/document-share.service.ts:110-112`
- Reader page `/d/[token]` works signed out when link access is on; headers `cache-control: private, no-store`, `x-robots-tag: noindex, nofollow`, `referrer-policy: no-referrer`. `apps/web/src/routes/(public)/d/[token]/+page.server.ts:1-22`
- Body rendered with `{@html renderMarkdown(shown.content)}`. `apps/web/src/routes/(public)/d/[token]/+page.svelte:272-273`
- Guest APIs: `apps/web/src/routes/api/share/documents/[token]/+server.ts`, `.../comments/+server.ts`, `.../request/+server.ts`. Comment rate limit 30 per 10 minutes, invites 30 per day. `apps/web/src/lib/server/document-share.service.ts:87,96`
- Pictures in a shared document: `/d/[token]/asset/[assetId]` checks the picture is actually in the shared text, then 302s to a 30-minute signed Storage URL. `apps/web/src/lib/server/document-share.service.ts:1415-1440`
- Public pages: table `onto_public_pages` with `slug`, `published_content` snapshot, `published_version_number`, `noindex`, `visibility`, `live_sync_enabled`, view counts. `packages/shared-types/src/database.types.ts:20507-20538`. Route `/p/[slug]` and `/p/[slugPrefix]/[slugBase]`. `apps/web/src/routes/(public)/p/[slug]/+page.server.ts:10-70`; rendered with `renderMarkdown`. `apps/web/src/routes/(public)/p/[slug]/+page.svelte:183-184`
- Public pages pass a content review before publish and on live sync (text and image findings, policy version). `supabase/migrations/20260428000002_add_public_page_content_reviews.sql:4-20`
- Chat shares: table `chat_session_shares` with `token`, `snapshot` JSON, `included_message_ids`, `revoked_at`, `view_count`, `review`. `packages/shared-types/src/database.types.ts:8875-8892`; route `/share/[token]` with the same no-store headers. `apps/web/src/routes/(public)/share/[token]/+page.server.ts:4-13`; a signed review step precedes sharing. `apps/web/src/lib/server/chat-share.service.ts:18-30`
- `/s/[slug]` is a marketing short-link redirect, not content sharing. `apps/web/src/routes/s/[slug]/+server.ts:8-16`

### Inferences
- The document-share token scheme, levels, people table and Share window can be reused for artifacts if an artifact is a document (section 5, shape a), or copied if it is its own table.
- The reader page pattern (token page on the main origin that decides access, then renders) can host an artifact only as a sandboxed frame inside it; the page itself must stay trusted chrome.
- Public publishing of model-written HTML would need its own review rule; the existing public-page review is about text and images, not scripts.

### Gaps
- `document_share_levels` migration body was not read line by line; the comment/edit level details come from the service header.
- Whether shared pages are ever cached by Vercel's CDN was not traced beyond the `no-store` header.

## 7. Files, assets and structured tables as data sources

### Takeaway
Project files live in a private Supabase Storage bucket with a redirect-to-signed-URL pattern, limited to images and PDFs. Structured tables already exist (rows in `onto_document_rows`, up to 10,000 rows) with a shared load/query/aggregate/CSV module, which is the natural data source for a data-analysis artifact.

### Cited Findings
- `onto_assets` row: `kind`, `content_type`, `storage_bucket`, `storage_path`, `file_size_bytes`, `extracted_text`, OCR fields, `project_id`. `packages/shared-types/src/database.types.ts:17893-17926`
- Private bucket `onto-assets`. `supabase/migrations/20260426000000_add_ontology_assets_with_ocr.sql:191-193`
- Upload API accepts only `image` or `pdf`, 25 MB image cap, via a signed upload URL. `apps/web/src/routes/api/onto/assets/+server.ts:8-11,54-56,256`
- Render route: access check, then redirect to a 30-minute signed URL, cached privately. `apps/web/src/routes/api/onto/assets/[id]/render/+server.ts:6-10,74,106`
- Other private buckets and signed-URL users: `brief-audio`, `user-exports`, `builder-profile-images`, `libri-assets`. `apps/web/src/routes/api/daily-briefs/[id]/audio-url/+server.ts:6,31`, `apps/worker/src/workers/export/userDataExportWorker.ts:34`, `apps/web/src/lib/server/builder-profile/builder-profile-images.ts:13`, `apps/web/src/lib/server/account-deletion.ts:40`
- PDF pages are stored as page pictures (`onto_asset_pages`) and read by a vision model. `supabase/migrations/20261130040000_onto_asset_pages.sql:19`, `packages/agentic-chat-runtime/src/tools/pdf-page-pictures.ts:26,253`
- Tables: "A table is a document (type document.table) whose rows live in onto_document_rows." `packages/agentic-chat-runtime/src/tools/table-reads.ts:3-7`; row shape `cells`, `cell_meta`, `position`, `version`. `packages/shared-types/src/database.types.ts:18405-18418`
- Limits: 10,000 rows, 50 columns, 100 rows per agent read (default 25), 300 chars per cell shown to a model. `packages/shared-agent-ops/src/tables/table-types.ts:25-43`
- Shared module exports `loadTable`, `listProjectTables`, `queryTable`, `computeColumnTotals`, `tableToCsv`, `formatTableForModelDetailed`. `packages/shared-agent-ops/src/tables/index.ts:6-20`, `packages/agentic-chat-runtime/src/tools/table-reads.ts:15-30`
- Chat tools: `get_onto_table_details`, `read_table_rows`, `create_onto_table`, `update_onto_table`, `update_onto_table_rows`. `packages/agentic-chat-runtime/src/catalog/definitions/tables.ts:122,145,219,271,325`; connector-side `list_onto_tables` schema in `packages/shared-agent-ops/src/gateway/op-execution-gateway.tables.schemas.ts`
- A table read returned to the model is fitted to 10,800 chars; "rows are dropped whole, never trimmed". `packages/agentic-chat-runtime/src/tools/table-reads.ts:9-13,42`

### Inferences
- The model can only see about 25 to 100 rows per read, so a "data crunch" over a 10,000-row table cannot be done by the model reading rows. The page must receive the full rows from the server (`loadTable` output as JSON) while the model sees only the schema and a sample (`describeTableSchemaForModel`).
- HTML is not an accepted asset kind, so storing artifacts in `onto-assets` would need a new kind and bucket rules; the signed-URL redirect pattern is reusable, but a signed Storage URL serving `text/html` would run on the Supabase Storage origin, not a BuildOS origin.

### Gaps
- Storage bucket MIME restrictions and size limits for `onto-assets` were not read.
- Whether Supabase Storage forces `Content-Disposition: attachment` or a sandboxing CSP on HTML objects was not checked (external behavior, outside this repo).

## 8. Security posture today

### Takeaway
There is no Content-Security-Policy anywhere in the app, every response carries `X-Frame-Options: DENY`, there is no second origin for user content, and no existing iframe allows scripts. Running model-written JavaScript safely is new ground: it needs a sandboxed frame without same-origin access, and that frame cannot load a BuildOS page URL because of the DENY header.

### Cited Findings
- No `csp` block in the SvelteKit config. `apps/web/svelte.config.js:20-80`. The only CSP strings in `apps/web/src` are for email previews. `apps/web/src/lib/utils/emailTemplate.ts:105`, `apps/web/src/lib/components/email-campaigns/EmailRenderFrame.svelte:28-29`
- Headers set in the handle hook on every response: `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(self), geolocation=()`. `apps/web/src/hooks.server.ts:781-792`
- Headers must be set in the hook: the Vercel adapter's output config makes Vercel ignore a `headers` block in `vercel.json`. `apps/web/src/hooks.server.ts:773-780`
- HSTS in production: `max-age=63072000; includeSubDomains; preload`. `apps/web/src/hooks.server.ts:793-798`
- "The app sends `X-Frame-Options: DENY`, so normal iframes fail." `docs/testing/AGENT_GOTCHAS.md:143`
- Existing iframes of generated HTML are all email previews using `srcdoc` with `sandbox="allow-popups allow-popups-to-escape-sandbox"` (no `allow-scripts`) plus a meta CSP `script-src 'none'`. `apps/web/src/lib/components/email-campaigns/EmailRenderFrame.svelte:28-39,60-65`, `apps/web/src/lib/components/email/EmailPreview.svelte:160-163`, `apps/web/src/routes/admin/welcome-sequence/+page.svelte:838-841`, `apps/web/src/routes/admin/email-sequences/+page.svelte:1391-1394`
- `{@html}` is used in 35 Svelte files; the rule is "At each `{@html}`, name the sanitizer or trusted source in the lint comment." `apps/web/AGENTS.md`; chat replies render through `renderAgentMarkdown`. `apps/web/src/lib/components/agent/AgentMessageList.svelte:1285,1341`
- Sanitizer: one policy, two engines; "A policy that needs more (inline styles, iframes, srcset, boolean attributes) is server-only". `apps/web/src/lib/utils/html-sanitizer/policy.ts:1-15`; free browser check script. `docs/testing/AGENT_GOTCHAS.md:336-341`
- Auth cookies: Supabase SSR cookies named `sb-<ref>-auth-token(.N)`, set through `event.cookies.set(name, value, { ...options, path: '/' })` with no `domain` given in code. `apps/web/src/hooks.server.ts:207,262-277`
- `www.build-os.com` redirects to the apex. `apps/web/src/hooks.server.ts:308`
- CSRF: SvelteKit's origin check is disabled globally (`trustedOrigins: ['*']`) for OAuth clients, and the hook re-applies a same-origin form-post guard. `apps/web/svelte.config.js:41-47`, `apps/web/src/hooks.server.ts:47`
- Bearer tokens are accepted as an alternative to cookies (used by the phone app). `apps/web/src/hooks.server.ts:253-261`
- Mobile shows raw HTML as text, "never interpreted". `apps/mobile/src/lib/markdown.ts:4-8`

### Inferences
- With no `domain` attribute the auth cookies are host-only for `build-os.com`, so a subdomain such as `artifacts.build-os.com` would not receive them. (Inference from the absence of a domain option; the Supabase SSR default was not read.)
- Because the app has no CSP, a model-written page rendered in the main origin (or in a frame with `allow-same-origin`) could read the session and call any API as the user. The safe options visible from this code are: `srcdoc` iframe with `sandbox="allow-scripts"` and no `allow-same-origin` (opaque origin, already the house pattern minus scripts), or a separate registrable domain for artifact content.
- A URL-based frame on the main origin needs a route-level exception to `X-Frame-Options: DENY` (the helper already lets a route keep its own `Referrer-Policy`, `apps/web/src/lib/server/security-headers.ts:8-11`, but overwrites every other header).
- HSTS `includeSubDomains; preload` means any artifact subdomain must be HTTPS from day one.
- A sandboxed page with scripts but no network policy can still send data out (fetch, image beacons). A CSP inside the artifact document (meta tag, as the email frame does) is the existing in-repo technique for that.

### Gaps
- Supabase SSR cookie defaults (`SameSite`, `Domain`) were not read from the library; `packages/supabase-client/src/index.ts` was only skimmed.
- No existing second domain or subdomain for user content was found by grep (`build-os.com` hostnames only); DNS and Vercel domain settings are outside the repo.

## 9. Export machinery (PDF, slides, screenshots)

### Takeaway
Nothing in the repo can turn HTML into a PDF, a PowerPoint file or a screenshot. There is no headless browser in any runtime, and the Railway worker image is plain Node. The only image pipeline is satori plus resvg (SVG to PNG) on Vercel, which does not render arbitrary HTML.

### Cited Findings
- No `puppeteer`, `chromium`, `pptx`, `pdfkit`, `jspdf`, `pdf-lib`, `html2canvas`, `reveal` or `marp` in any `package.json` (grep across the repo excluding `node_modules`).
- `@playwright/test` is a web devDependency used for tests only. `apps/web/package.json:57-59,85`
- `satori` 0.63.2 and `@resvg/resvg-wasm` 2.6.2 on web. `apps/web/package.json:163,190`; used for share cards and email art; "A native rasterizer (sharp) can't load on Vercel". `apps/web/src/lib/server/image-render.ts:1-6`
- Worker has `pdfjs-dist` (reading PDFs), `sharp`, `marked`, `sanitize-html`. `apps/worker/package.json:61-67`; reader at `apps/worker/src/workers/assets/pdfReader.ts`
- Railway builds with Railpack and starts plain Node (`node apps/worker/dist/chat-worker.js`, `node apps/worker/dist/index.js`). `railway.chat.toml:8-9,22`, `railway.toml:9-10,29`; `nixpacks.toml:8` lists only `nodejs_22`. No Chromium or apt packages are declared.
- Vercel functions default to 512 MB memory and 10 s duration, Node 22, region `sfo1`; routes override per file. `apps/web/svelte.config.js:21-33`; example override `maxDuration: 60`. `apps/web/src/routes/api/chat/proposal-cards/[id]/+server.ts:23-24`
- Existing downloads are raw `Response` objects with `Content-Disposition`, e.g. CSV. `apps/web/src/routes/api/onto/tables/[id]/export.csv/+server.ts:28-37`
- Long-running export precedent: the "Download my data" zip is built by a worker queue job, uploaded to the private `user-exports` bucket, with a 7-day signed download. `apps/worker/src/workers/export/userDataExportWorker.ts:1-9`, `apps/web/src/routes/api/account/exports/[id]/download/+server.ts:82`

### Inferences
- PDF export has a zero-infrastructure route: print CSS in the artifact template plus the browser's own Print to PDF. Server-side PDF or screenshots would need a headless browser added to a Railway service (a new build dependency and memory cost) or a third-party rendering API (new vendor, new spend).
- Slideshow mode can be a second HTML template (sections as slides) with no new dependency. A real `.pptx` needs a new library (for example a pure-JS PPTX writer) and a structured slide model from the model, not HTML conversion.
- Server exports that take more than a few seconds fit the existing queue job plus Storage plus signed URL pattern, not a Vercel function.

### Gaps
- Railpack's base image contents (fonts, shared libraries) are not described in the repo; whether Chromium could run there is unknown.

## 10. "An artifact from all the data in a project": existing data assembly

### Takeaway
Several server functions already assemble a whole project as JSON under an access check, and they can feed an artifact directly. What the model sees today is deliberately small (packets, 6,000-char tool results), so the page data must be injected by the server, not retyped by the model.

### Cited Findings
- `loadProjectGraphData(supabase, projectId, options)` loads project, plans, tasks, goals, milestones, documents (metadata only, no body), requirements, metrics, sources, risks and edges in parallel. `packages/shared-agent-ops/src/ontology/project-graph-loader.ts:1-14,145-159,261-350`
- HTTP: `GET /api/onto/projects/[id]/graph` (node limit 600 by default, member access required). `apps/web/src/routes/api/onto/projects/[id]/graph/+server.ts:1-8,19-22`; `GET /api/onto/projects/[id]/full` uses one RPC `get_project_full()`. `apps/web/src/routes/api/onto/projects/[id]/full/+server.ts:1-12`
- Status packet (the connector's `get_onto_project_status`): bounded lists, defaults 8 recent, 8 tasks, 8 events, 20 collaborators, plus a Start Here excerpt. `packages/shared-agent-ops/src/gateway/op-execution-gateway.project-status.ts:407-412,443`
- Chat read tools `get_project_overview`, `get_workspace_overview`, `get_onto_project_graph`. `packages/agentic-chat-runtime/src/tools/shared-read-dispatch.ts:98,115-116`; payload builders in `packages/agentic-chat-runtime/src/tools/overview-reads.ts:1-25`
- Context finder: one condensed packet per entity; documents are outline-first (title, description, headings; no body). `packages/agentic-chat-runtime/src/context-finder/packets.ts:1-8`. Load limits per project: 300 documents, 400 tasks, 100 each of goals, plans, milestones, risks. `packages/agentic-chat-runtime/src/context-finder/load.ts:37-44`. Packet text limits: 150 to 160 chars, 40 headings. `packages/agentic-chat-runtime/src/context-finder/packets.ts:94-100`. Snapshot lists 12 items per section. `packages/agentic-chat-runtime/src/context-finder/snapshot.ts:13-22`
- Daily brief has its own loader. `apps/worker/src/workers/brief/ontologyBriefDataLoader.ts`, `apps/worker/src/workers/brief/ontologyBriefGenerator.ts`
- External connector ops share one gateway. `packages/shared-agent-ops/src/gateway/op-execution-gateway.external.ts`; the MCP package is a thin local bridge (`client.ts`, `config.ts`, `index.ts`). `packages/buildos-mcp-server/src`
- "You are here" block capped at 1,800 chars. `docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:47-51`
- Model-facing size caps: tool payload 6,000 chars, document 16,000, tree 24,000; inline document body 6,000. `packages/agentic-chat-runtime/src/loop/tool-payload-compaction.ts:27,44,56`, `packages/agentic-chat-runtime/src/loop/document-read-budget.ts:17`
- Read tools in the worker run with a service-role client plus explicit actor scoping through an access port. `packages/agentic-chat-runtime/src/tools/overview-reads.ts:6-10`

### Inferences
- The natural split: the model (or a dedicated writer model) writes a page that reads a known JSON shape from an injected data block; the server fills that block at render time from `loadProjectGraphData` (and `loadTable` for tables). This keeps tokens low, keeps numbers exact, and lets the page refresh with live data without another model call.
- The context finder's compact project form (packets plus snapshot) is the existing "small version" to show the writer model so it knows what fields and volumes exist.
- Injecting live project JSON into a shared artifact raises an access question the code already answers per surface: a share token page uses the service role after its own checks, so a shared artifact needs a frozen data snapshot or a token-scoped data endpoint, never the viewer's own session.

### Gaps
- Whole-project payload size was not measured (no queries were run). Upper bounds by count are in the finder limits above; byte size per project is unknown.
- `get_project_full()` SQL body and the graph loader's task columns were not read in detail.

## 11. Charts, visuals and design tokens already in the app

### Takeaway
No charting library is bundled; the only visualization dependency is Cytoscape for graphs, and existing charts are hand-built. The Inkprint design system is a set of CSS custom properties with a ready-made standalone CSS package in `static/`, which an artifact template can inline to look native.

### Cited Findings
- Visualization dependencies: `cytoscape`, `cytoscape-cola`, `cytoscape-cose-bilkent`, `cytoscape-dagre` only. `apps/web/package.json:169-172`. No `chart.js`, `d3`, `layerchart`, `echarts`, `mermaid` or `@xyflow` in web or mobile package files (grep).
- Chart components exist without a chart library, e.g. `apps/web/src/lib/components/analytics/VisitorContributionChart.svelte:3-4` (imports only date-fns and Button), `apps/web/src/lib/components/admin/ProjectActivityChart.svelte`, `apps/web/src/lib/components/sms/monitoring/LLMMetricsChart.svelte`.
- Inkprint tokens: HSL triplets for `--background`, `--foreground`, `--card`, `--muted`, `--border`, `--accent` (burnt orange `24 80% 40%`), `--destructive`, `--warning`, `--success`, `--info`, shadows, motion speeds, `--font-mono`. `apps/web/src/lib/styles/inkprint.css:10-74`; 119 custom-property lines in the file.
- "The public modular package in static/design-library/inkprint-textures is generated from this file by scripts/sync-inkprint-design-library.mjs." `apps/web/src/lib/styles/inkprint.css:1-4`; files include `color-system.css`, `textures-core.css`, `shadows.css`, `motion.css`, `all-textures.css`, `demo.html`. `apps/web/static/design-library/inkprint-textures/`
- Design system doc: `apps/web/docs/technical/components/INKPRINT_DESIGN_SYSTEM.md` (named in `apps/web/AGENTS.md`). Light and dark support is a stated convention there.
- Mobile colors are "generated from the web's Inkprint tokens". `apps/mobile/AGENTS.md`
- Inter font files are bundled for server image rendering. `apps/web/src/lib/server/image-render.ts:9-10`

### Inferences
- An artifact shell (fixed `<head>` with Inkprint variables, base typography, print CSS, light/dark) written once by hand, with the model filling only the body and a small script, would make artifacts look native and cut output tokens.
- With no chart library in the bundle, charts inside a sandboxed artifact must be either hand-written SVG by the model, or a library inlined into the shell or loaded from a CDN that the artifact's CSP allows. That is a real design fork (size and offline behavior vs. model reliability).

### Gaps
- The static Inkprint package's total size and whether it is current with `inkprint.css` were not checked.

## 12. Mobile

### Takeaway
The Expo app renders chat cards natively from the same envelope and has no WebView dependency. Showing an artifact on the phone today means opening a URL in the in-app browser; an embedded view would need a new native module and a development build.

### Cited Findings
- Dependencies: `expo-web-browser`, `react-native-svg`, `marked`; no `react-native-webview`. `apps/mobile/package.json:18-48`
- Proposal cards are drawn natively: "Mirrors the website's ProposalCard at phone size". `apps/mobile/src/components/chat/proposal-card.tsx:1-4`; the phone reads the envelope "structurally (no runtime dependency on the package)" and "A field the phone does not know is simply not shown". `apps/mobile/src/lib/chat/proposals.ts:2-9`; known kinds list. `:30-38`
- Links open with `WebBrowser.openBrowserAsync`. `apps/mobile/src/app/chat.tsx:254-255`
- "A library with native code... needs a development build; do not add one without a product decision." and "The app never queries Supabase tables directly. Use `@buildos/api-client`". `apps/mobile/AGENTS.md`
- The phone authenticates with a bearer token rather than cookies. `apps/web/src/hooks.server.ts:253-261`

### Inferences
- The lean phone path is a native card with title, summary and an "Open" key that launches the artifact's own URL in the system browser sheet. That requires the artifact to have a URL that works without the app's bearer token (a share-style token link, or a short-lived signed view link).
- An unknown card kind is silently not shown on the phone, so shipping a new kind on web first is safe.

### Gaps
- Whether `expo-web-browser` shares cookies with Safari on the target iOS version (which would decide if a signed-in artifact URL works) was not checked; it depends on Expo SDK 58 behavior outside this repo.

## 13. Cost tracking and caps

### Takeaway
Every model call is logged per user, project, chat session and turn with dollar cost and an `operation_type`, so artifact generations can be metered by adding one operation type. A per-call dollar cap helper and a credit-based billing gate exist; the billing gate is off by default.

### Cited Findings
- `llm_usage_logs` columns include `user_id`, `project_id`, `chat_session_id`, `turn_run_id`, `operation_type`, `model_requested`, `model_used`, `prompt_tokens`, `completion_tokens`, `reasoning_tokens`, `total_cost_usd`, `openrouter_usage_cost_usd`, `max_tokens`, `streaming`. `packages/shared-types/src/database.types.ts:16980-17021`; summary table `llm_usage_summary`. `:17160`
- Logger: `packages/smart-llm/src/usage-logger.ts`. Chat operation types in use: `agentic_chat_worker_stream`, `agentic_chat_document_draft`, `agentic_chat_document_draft_check`, `agentic_chat_tool_selection`, `agentic_chat_context_finder`, `agentic_chat_web_search`, and others (grep of `operationType:` in the worker and runtime).
- Drafter calls attach `userId`, `chatSessionId`, `turnRunId`, `projectId`. `apps/worker/src/workers/agentic-chat/tools/document-drafter-port.ts:84-89`
- Per-call cap helper: `planJSONRequestSpend({ models, requestedMaxTokens, maxCostUsd })` picks a model and caps output so cost fits a reservation; `LLMSpendLimitError`. `packages/smart-llm/src/spend-guard.ts:15-22,36-44,66-70`
- OpenRouter `max_price` is sent when a dispatch gate is present. `apps/worker/src/workers/agentic-chat/provider/openrouter/open-route.ts:379-385`, `apps/worker/src/workers/agentic-chat/provider/contracts.ts:140,288`
- Credit limits: free 400 credits, Pro 2,000, Power 7,500. `packages/shared-types/src/consumption-billing.ts:3-8`; evaluated after a turn. `apps/worker/src/workers/agentic-chat/turn/turn-finalizer.ts:123-132`, `apps/worker/src/workers/agentic-chat/effects/consumption-billing.ts:26-48`; gate flag `PRIVATE_ENABLE_CONSUMPTION_BILLING_GATE` defaults to false. `apps/worker/src/workers/agentic-chat/host/config.ts:239-243`
- Admission enforces a per-user rate limit over a 60-second window and a capacity ceiling. `supabase/migrations/20261017201000_agentic_chat_admission_rate_limit.sql:77`, `docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:96-99`
- OpenRouter balance is checked by a cron every 15 minutes. `apps/web/vercel.json:5-8`
- Paid validation needs explicit approval for every run. `AGENTS.md` ("Paid tests need explicit approval, every run")

### Inferences
- A per-user daily cap on artifact generations is a count over `llm_usage_logs` (or over artifact rows) filtered by a new operation type such as `agentic_chat_artifact_draft`; no new metering table is required.
- Free export and tweak paths that do not call a model (print to PDF, find-and-replace edits applied by code) cost nothing and need no cap.

### Gaps
- How credits map to dollars, and whether drafter-port calls count toward credits, was not traced.
- No per-turn dollar ceiling for acting passes was found; only token, round and time budgets (section 1).

## 14. Things already named "artifact"

### Takeaway
"Artifact" is already a heavily used internal word, mostly for the immutable input of a chat turn. A new user-facing "artifacts" feature needs a distinct code name to avoid confusion in the chat worker.

### Cited Findings
- Chat turn input: table `chat_turn_input_artifacts` (243 identifier hits), created in `supabase/migrations/20260801010000_agentic_chat_worker_phase2a_trust_foundation.sql:157`; described as "immutable input artifact". `docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:74,96-97,185-186`; related names `input_artifact_id`, `TurnInputArtifactV*`, `AGENTIC_CHAT_INPUT_ARTIFACT_VERSION`, `cleanup_agentic_chat_worker_artifacts` (identifier counts from grep: 686 `artifact`, 274 `artifacts`).
- Libri (books) derived artifacts: `derived_artifacts`, `artifact_type`. `supabase/migrations/20260829204949_libri_derived_artifacts_profiles.sql`
- Cycles: `artifact_refs`, `artifact_created`. `supabase/migrations/20260825211343_cycles_v0_foundation.sql`, `apps/worker/src/workers/cycle/dailyBriefCycleHandler.ts`
- Gmail relevance scoring: `artifact_overlap`, and an admin tab labelled "Artifacts". `apps/web/src/lib/server/gmail-relevance/metadata-scorer.ts`, `apps/web/src/routes/admin/gmail-relevance/+page.svelte:8,20`
- Agent runs: `RunResultArtifact` and `artifacts?: RunResultArtifact[]`. `packages/shared-types/src/agent-work.types.ts:117,228`; agent bootstrap: `BuildosAgentBootstrapArtifact`. `packages/shared-types/src/agent-call.types.ts:479-490,549`
- User-facing copy: the `/skills` page has an "agent-artifacts" heading. `apps/web/src/routes/skills/+page.svelte:1265-1270`; admin workflow view shows "Input artifact". `apps/web/src/lib/components/admin/chat/workflow/WorkflowNodeDetail.svelte:68`

### Inferences
- Inside `apps/worker/src/workers/agentic-chat` and `packages/shared-types`, a new table or type simply called `artifacts` would collide in meaning with the turn input artifact. A different internal noun (page, canvas, generated page) for tables, tool names and types avoids that, whatever the product calls it.

### Gaps
- None material; `RunResultArtifact`'s shape was not read.

## Summary lists

### (1) Reusable pieces
- Proposal-card rail end to end: envelope and kind spec (`packages/shared-agent-ops/src/chat-cards/proposal-card.ts:91-165`), read-kind tool registration (`packages/agentic-chat-runtime/src/catalog/registry.ts:95-96`), worker card identity (`apps/worker/src/workers/agentic-chat/tools/execution-adapter.ts:700-712`), web resolver and handler registry (`apps/web/src/lib/server/proposal-cards/proposal-card.service.ts:8-25`, `registry.ts:17-25`), Svelte card (`apps/web/src/lib/components/agent/ProposalCard.svelte`), phone card (`apps/mobile/src/components/chat/proposal-card.tsx`).
- "Details beside the card, fetched by id" for large text (`card_details`, `apps/web/src/routes/api/chat/proposal-cards/[id]/details/+server.ts`).
- Separate writer-model port pattern with usage logging (`apps/worker/src/workers/agentic-chat/tools/document-drafter-port.ts:96-113`, `packages/agentic-chat-runtime/src/tools/document-drafter.ts:46-54`), including its 180 s tool deadline (`execution-adapter.ts:170`).
- SmartLLM service and model lanes for non-chat calls (`packages/smart-llm/src/smart-llm-service.ts:1854-1888,2362`, `model-config.ts:1129-1144`), spend guard (`packages/smart-llm/src/spend-guard.ts:36-70`).
- Flag patterns: web-mounted tool behind an env flag (`apps/web/src/lib/services/agentic-chat-v2/scaffold-variant.ts:26-32,139`), per-user `feature_flags` plus admin page (`apps/web/src/lib/utils/feature-flags.ts:21-47`, `apps/web/src/routes/admin/feature-flags/+page.server.ts`).
- Document version history: service, API, panels (`packages/shared-agent-ops/src/ontology/versioning.service.ts:9-37`, `apps/web/src/routes/api/onto/documents/[id]/versions/`, `DocumentVersionHistoryPanel.svelte`).
- Find-and-replace and section edit shapes for tweaks (`packages/agentic-chat-runtime/src/catalog/definitions/ontology-write.ts:1362-1460`).
- Share links: HMAC token scheme, levels, people, requests, Share window, reader page headers (`apps/web/src/lib/server/document-share.service.ts:18-22,84-125`, `apps/web/src/routes/(public)/d/[token]/+page.server.ts:11-17`, `apps/web/src/lib/components/ontology/DocumentShareWindow.svelte`).
- Public page publishing with content review (`onto_public_pages`, `supabase/migrations/20260428000002_add_public_page_content_reviews.sql`).
- Private Storage plus redirect to short-lived signed URL (`apps/web/src/routes/api/onto/assets/[id]/render/+server.ts:6-10,74`).
- Sandboxed `srcdoc` iframe with a meta CSP (`apps/web/src/lib/components/email-campaigns/EmailRenderFrame.svelte:28-39,60-65`).
- Whole-project JSON loaders (`packages/shared-agent-ops/src/ontology/project-graph-loader.ts:261`, `/api/onto/projects/[id]/graph`, `/full`), compact project form (`packages/agentic-chat-runtime/src/context-finder/packets.ts`, `snapshot.ts`), table load/query/CSV (`packages/shared-agent-ops/src/tables/index.ts:6-20`).
- Inkprint tokens and the standalone CSS package (`apps/web/src/lib/styles/inkprint.css:10-74`, `apps/web/static/design-library/inkprint-textures/`).
- Usage logging per user, project, turn and operation (`llm_usage_logs`, `packages/shared-types/src/database.types.ts:16980-17021`).
- Raw download responses and the queue-job export pattern (`apps/web/src/routes/api/onto/tables/[id]/export.csv/+server.ts:28-37`, `apps/worker/src/workers/export/userDataExportWorker.ts:1-9`).
- `ErrorBoundary` wrapper required around model output surfaces (`apps/web/AGENTS.md`).

### (2) Gaps (what does not exist)
- No store for HTML pages: no table, no document type, no asset kind (assets accept only image and pdf, `apps/web/src/routes/api/onto/assets/+server.ts:8-11`).
- No iframe anywhere that allows scripts; no sandbox host page, no message bridge between a frame and the app.
- No Content-Security-Policy on the app, and no second origin or subdomain for user content.
- No way to frame a BuildOS URL at all (`X-Frame-Options: DENY`, `apps/web/src/hooks.server.ts:782`).
- No headless browser, PDF generator, PPTX writer or slide framework in any package or deploy image.
- No chart library in the bundle (Cytoscape only).
- No WebView in the phone app.
- No model path sized for a full HTML page: acting cap 12,000 tokens shared with reasoning, 64 KiB tool-argument limit, drafter cap 14,000 tokens and 40,000 chars per body.
- No runtime (no-redeploy) kill switch for chat tools, and no per-project flag table found.
- No per-user cap specific to a feature; only the global rate limit and the (off by default) credit gate.
- No measurement in the repo of DeepSeek V4.1 Flash writing long HTML, and one recorded failure mode of long structured output on Flash (`apps/worker/src/workers/agentic-chat/tools/document-drafter-port.ts:10-17`).

### (3) Hard constraints the design must respect
- The web admits, the worker executes; the worker never imports web code and the general worker never imports the chat composition (`docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:181-184`). Shared logic goes in `packages/agentic-chat-runtime`, `packages/shared-agent-ops`, `packages/shared-types`.
- Deploy the worker before the web mounts a new tool; the tool surface is frozen per turn and the worker fails closed on unknown tools (`docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:25-29,185-186`).
- Acting output is capped at 12,000 tokens including hidden reasoning, DeepSeek ignores reasoning limits, and tool arguments over 64 KiB are a permanent failure (`output-budget.ts:11`, `openrouter-client.ts:112-117`, `stream-tool-calls.ts:99-102`).
- Size ceilings on the wire: 480 KiB tool result, 160 KiB per stream event, 64 KiB per card entry, 192 KiB projection (`execution-adapter.ts:154`, `stream-payload-budget.ts:29-39`). The HTML must not ride in the stream.
- Turn limits: 16 rounds, 40 tool calls, 300 s provider budget, 360 s hard cap, chat consumer concurrency 1, tight lease timings (`executor-contracts.ts:41-50`, `docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:102-112,202-205`). A slow generation blocks that worker slot.
- Refactors in `provider/` must not change request bytes or hashes (`docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:226-228`); admission must not gain awaited round trips (`:229-230`).
- Never decide meaning with regex over user or model text; intent arrives through tool arguments, structured fields or UI actions (`AGENTS.md`, `docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:209-212`).
- Model choice lives in code with fallbacks; no env pins to fix a run; every request needs a zero-data-retention host (`docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:213-216`, `apps/worker/src/workers/agentic-chat/host/config.ts:60-64`). A reviewer or checker must be a different model family from the acting model (`bootstrap.ts:896-948`).
- Jev is never named in user-facing copy (`docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:206-208`).
- Every response gets `X-Frame-Options: DENY`, `nosniff`, HSTS with `includeSubDomains; preload` (`apps/web/src/hooks.server.ts:781-798`). Security headers must be set in the hook, not `vercel.json` (`:773-779`).
- Model output rendered in the app goes through the shared sanitizer, each `{@html}` names its sanitizer, and such surfaces are wrapped in `ErrorBoundary` (`apps/web/AGENTS.md`). Model-written script therefore cannot run in the main document.
- Normal requests use the user-scoped Supabase client; the admin client only for explicit privileged steps after an access check (`CLAUDE.md` Constraints, `document-share.service.ts:13-16`). JSON endpoints return `ApiResponse`; downloads may be raw.
- Database changes: new migration files only, rehearsed, applied one at a time; new functions are server-only by default (`AGENTS.md` Database migrations).
- Vercel functions default to 10 s and 512 MB; sharp cannot load on Vercel (`apps/web/svelte.config.js:31-32`, `apps/web/src/lib/server/image-render.ts:3-5`). Heavy rendering belongs on a Railway worker, which today has no browser.
- Phone app: no native modules without a product decision, no direct Supabase access, unknown card kinds are hidden (`apps/mobile/AGENTS.md`, `apps/mobile/src/lib/chat/proposals.ts:8`).
- Any live model run to test this costs money and needs explicit approval per run, stating scope, acting model and cost (`AGENTS.md` Paid tests).
- Local dev reads and writes production (`AGENTS.md` Validation); test only as the BuildOS Test account.
- The word "artifact" already names the immutable chat turn input (`chat_turn_input_artifacts`); pick a different internal name for tables, tools and types (section 14).
