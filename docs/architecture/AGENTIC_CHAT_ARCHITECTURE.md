<!-- docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md -->

# Agentic Chat architecture

**Status:** current reference. Last verified 2026-11-30 against commit `5a654055b`; the
"Where a chat is" section was added 2026-12-05 (tasker 176).

This is the map of how one chat message becomes an answer: which process runs each stage, where
the code lives, and what must stay true. It replaces the 2026-09-02 turn-executor audit as the
architecture entry point (that audit is now historical). When this doc and the code disagree, the
code wins. Fix this doc in the same change.

## One engine

Every chat turn runs on one engine: the web app **admits** the turn, and the dedicated
**chat worker** on Railway **executes** it. The old synchronous SSE engine and its
`transport_renegotiate` fallback are gone (one-engine cutover, 2026-09-04). If a turn needs a tool
the worker cannot execute, admission refuses it. Nothing falls back to another engine.

Tool surfaces depend only on chat context: `global`, `project` or `project_create`
(`GATEWAY_SURFACE_PROFILE_NAMES` in `packages/agentic-chat-runtime/src/catalog/surfaces.ts`). The
nine older profiles (`global_basic`, `project_write_document`, …) that the audit describes no
longer exist. They were partly chosen by regex over the message.

One deploy flag widens the `global` and `project` surfaces: with
`AGENTIC_CHAT_REACH_TOOLS_ENABLED=true` on the web (default off), `open_item` (open any id,
whatever kind it is) and `list_items` (list one kind of thing under any place) are mounted, and
project chats keep `search_all_projects`. The worker knows both tools either way, so deploy the
worker first. Jev never trims those three once a turn carries them.

## Where a chat is, and how it reaches further (2026-12-05, tasker 176)

A chat is opened on one thing (a project, a task, a document, an event, a brief, a person) or on
nothing (the Everything chat). Reading never moves the chat. Five pieces let it reach up, down
and sideways from there:

- **One address for chat buttons (web).** A page calls `openContextChat({ id, kind })` or
  `openContextChat({ view: 'calendar' | 'everything' })`
  (`apps/web/src/lib/components/agent/open-context-chat.ts`). The shell asks
  `GET /api/agent/v2/address`, which resolves the id and returns the launch props
  (`chat-address.ts`). The send request, the saved chat and the phone app still use the older
  fields (`context.type` + `entityId`, `projectFocus`, `knowledgeFocus`); the address is turned
  into them.
- **"Where does this sit" lookup.** `resolveWhereItSits`
  (`packages/shared-agent-ops/src/ontology/where-it-sits.ts`) answers, for any id, its kind,
  home project, parent project and chain of parents (goal, plan, folder). The pieces below use it.
- **"You are here" block (web, prompt).** Section `you_are_here`
  (`packages/agentic-chat-runtime/src/context/you-are-here-frame.ts`, rendered by
  `agentic-chat-lite/prompt/you-are-here-section.ts`): where the opened item sits, what is beside
  it, and in a shared project which tasks are the person's. At most 1,800 characters; zero
  characters and zero reads for a solo project with nothing opened.
- **Picker and carry (worker, opening pass).** The context finder runs for every account, in
  project, Everything, calendar and brief chats. A calendar or brief chat with no project points
  it at what the button was on (`provider/chat-door-anchors.ts`: the event's project and task,
  the brief's projects). The carry (what the chat's last turns used) belongs to the chat, not to
  one project, and access to another project's records is re-checked every message
  (`provider/chat-carry.ts`, `chat-carry-access.ts`). There is no per-account switch.
- **Reach tools.** `open_item` and `list_items`, described under "One engine".

After the turn, capture leaves out a turn whose tool calls touched only other projects, so a
question about one project asked inside another project's chat is not filed under the wrong one
(`apps/worker/src/workers/chat/checkpoint/checkpointCapture.ts`). Those words are not filed
anywhere else yet.

Measured effect and the real-usage numbers to compare against after deploy:
[chat-hierarchy-bench-2026-12-05](../research/chat-hierarchy-bench-2026-12-05/README.md).

## A long paste stays readable for the whole chat (2026-12-15, tasker 178)

Always on, no switch (DJ, 2026-12-15). A chat with no long message gets byte-for-byte the
history, tools and prompt it got before.

- **What it is.** A user message of 1,500 characters or more (typed, pasted, dictated, or
  attached file text) becomes a "saved text": one `chat_saved_texts` row that points at the
  message. The text is never copied; it stays in `chat_messages.content`. Names and limits:
  `packages/shared-types/src/chat-saved-text.ts`.
- **Saving.** The web calls `save_chat_saved_text_v1` after the admission response
  (`scheduleSavedTextForAdmittedTurn` in the turns route). Admission and prewarm also save any
  loaded long message that has no row yet. Parts are cut by
  `apps/web/src/lib/services/agentic-chat-v2/saved-texts/part-cutter.ts`.
- **What the model sees.** The text stays whole while it is in the last four messages. After
  that `composeFastChatHistory` puts a short card in the memory note (label, what it contains,
  how to read it), whether or not the message is among the loaded ones
  (`saved-texts/saved-text-cards.ts`). Prewarm builds the same card: admission adopts a
  ready-made prompt's history without comparing content.
- **The no-wait step.** A saved text out of view whose text fits 6,000 characters (newest
  first, together) rides the memory note whole instead of as a card, so the AI answers without
  a look-up (`saved-texts/saved-text-preload.server.ts`, `SAVED_TEXT_SHOWN_WHOLE_MAX_CHARS`).
  Chosen by size only. Measured 2026-12-16: average turn 5.4 s to 4.2 s, no look-ups, cost
  about the same.
- **Reading it back.** `read_saved_text` (`packages/agentic-chat-runtime/src/tools/saved-text-reads.ts`)
  takes `S1`, `S2` only, filters every query on the chat and the user, never goes through
  project access, and stores a trace with no text. The web mounts it only for chats that have a
  saved text; the worker keeps it on every message without asking the tool picker. It is not
  offered to the outside connector.
- **The label.** Queue job `label_chat_saved_text` on the daily-brief worker
  (`apps/worker/src/workers/chat/saved-text-label/`): one small model call per saved text,
  checked for length and kind in code. Until it lands the card says how the text starts.
- **What the person sees.** "Saved for this chat" under the message
  (`SavedTextLine.svelte`), a two sentence note, and a button that copies the text into a
  normal document by code (`/api/agent/v2/saved-texts`).

## Turn lifecycle

```
browser / phone ──POST /api/agent/v2/turns──► web admission (Vercel)
   │                                              │ prepare: access, history, context, prompt, tools
   │                                              │ create_agentic_chat_turn_with_job (one RPC: turn row +
   │                                              │   immutable input artifact + queue_jobs row)
   │                                              └► wake broadcast "agentic-chat-queue:wake" (best effort)
   │                                                        │
   │                                    chat worker (Railway, chat-worker.js)
   │                                       claim → lease → load artifact → begin fence
   │                                       provider loop: Jev tool selection + context finder (opening)
   │                                         → acting pass → tool batch → … → answer
   │                                         (proposed write batches are direct, or withheld for review)
   │◄── Realtime "chat-user:<uid>" ◄── stream publisher (persist first, then broadcast)
   │                                       finalize RPC (assistant message, last-turn context, events)
   └── reconcile from durable log when a broadcast was missed
                                     scheduler (general worker): chat title/summary, checkpoint capture
```

1. **Send.** The client (shared `packages/agentic-chat-client`, used by web and mobile) POSTs a
   command with `clientTurnId` and `streamRunId`. The browser sends only intent; everything else
   is derived on the server. A first send gets its session created inside the admission RPC.
2. **Prepare (web).** `prepareAgenticChatWorkerAdmission` checks access and, in parallel, reads
   history, context, last-turn continuity, attachments, knowledge focus and email connection
   state. It then builds the system prompt (lite prompt builder), selects the surface, applies the
   skill preload and situational rules, and hashes it all. A prewarmed prepared prompt
   (`/api/agent/v2/prewarm`, `agentic_chat_prepared_prompts`) can be adopted when its key matches.
3. **Admit (web).** One atomic RPC, `create_agentic_chat_turn_with_job`, writes the
   `chat_turn_runs` row, the `chat_turn_input_artifacts` row and the `agentic_chat_turn` queue job.
   It also enforces idempotency, the one-active-turn-per-session rule, the per-user rate limit and
   the capacity ceiling. A prepared-key or history race causes one re-prepare, never a failed send.
   The route answers 202 with a handle. It then fires a wake broadcast without waiting; the
   worker's 5 s safety poll covers a lost wake.
4. **Claim and lease (worker).** The isolated consumer (`agentic_chat_turn` is its only job type,
   default concurrency 1) claims with `claim_agentic_chat_turn` and starts the lease keeper, which
   renews every 15 s. It loads and validates the artifact, then crosses the
   `begin_agentic_chat_turn_execution` fence. No model call happens before that fence.
5. **Provider loop (worker).** `streamActingPass` runs the opening pass and every continuation.
   On the opening pass, Jev tool selection (which tool schemas the model sees) and the context
   finder (which records to inject, published as `context_selection` chips; every account, and
   project, Everything, calendar and brief chats) run concurrently. Both fail open. Each model response is one tool batch, compiled into an execution
   graph and run with up to 4 concurrent reads. The `TurnPhase` reducer decides what runs next and
   which tools each phase may call (`surfaceFor`). Budgets: 16 tool rounds, 40 tool calls, 300 s
   provider budget, 360 s hard cap per turn.
6. **Writes.** `write-routing.ts` is the direct-write floor. One batch of at most three
   independent ordinary operations executes directly. Anything contract-only, dependent, mixed or
   larger is withheld for an independent, SHA-bound mutation-batch reviewer, which can approve,
   ask for a revision, downgrade to read-only, or ask the user a question. Writes go through the
   worker mutation adapters into the shared op-execution gateway. Every write records an effect
   in `chat_turn_effects`; once a write may have started, it is never retried.
7. **Stream back.** The stream publisher persists semantic events and text batches
   (`persist_agentic_chat_semantic_event_batch`, `flush_agentic_chat_text_batches`) and then
   broadcasts on the user's private `chat-user:<uid>` Realtime channel. The client inbox orders
   events per turn. When it sees a gap or loses the broadcast, it reconciles from the durable log
   via `/api/agent/v2/turns/[id]/reconcile`.
8. **Finalize.** The finalizer joins pending effects (observations, prompt snapshot, billing) under
   a deadline. It then calls a `finalize_agentic_chat_turn*` RPC, which atomically writes the
   assistant message, terminal events and last-turn context. Failures go through
   `recover_agentic_chat_turn`. A turn that already made durable writes ends on the partial-
   completion lane, not a bare failure.
9. **After the turn (general worker, never in the turn's path).** The scheduler sweeps idle chats
   into `classify_chat_session` (title, summary, topics; the browser close is the fast path) and
   `capture_chat_checkpoint` (knowledge capture and project next step; a turn that worked only
   in other projects is left out of a project chat's capture). Undo of chat writes runs
   through the proposal-card and capture-checkpoint undo endpoints.

**Stop and dead workers.** Stop calls `/api/agent/v2/turns/[id]/cancel`. The worker observes the
cancel and aborts. When the worker is dead, Stop finalizes the turn once its lease is stale (45 s).
`recover_dead_agentic_chat_turns` runs from the worker's sweep every 15 s and from the web cron
every minute. It requeues or ends a turn 90–105 s after its last renewal.

**Explicit project review.** A turn with `reviewIntent` skips ordinary preparation. It is admitted
as a raw `agentic_chat_input_v4` request and runs the durable multi-agent review lane in the
worker's `workflow/` folder. See that folder's README.

## Where each stage lives

| Stage                                | Code                                                                                                                                                                                                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web chat UI                          | `apps/web/src/lib/components/agent/AgentChatModal.svelte`, `apps/web/src/lib/components/agent/agent-chat-session.ts`                                                                                                                                    |
| Shared client (web + mobile)         | `packages/agentic-chat-client/src/` (`worker-realtime-*`, `worker-turn-adoption.ts`, `agent-chat-worker-ui-adapter.ts`)                                                                                                                                 |
| Send / list / cancel / reconcile API | `apps/web/src/routes/api/agent/v2/turns/+server.ts`, `apps/web/src/routes/api/agent/v2/turns/[id]/`                                                                                                                                                     |
| Prewarm                              | `apps/web/src/routes/api/agent/v2/prewarm/+server.ts`, `apps/web/src/lib/services/agentic-chat-v2/prepared-prompt-store.server.ts`                                                                                                                      |
| Preparation                          | `apps/web/src/lib/services/agentic-chat-v2/worker-turn-preparation.server.ts`                                                                                                                                                                           |
| Context and history                  | `apps/web/src/lib/services/agentic-chat-v2/context-loader.ts`, `apps/web/src/lib/services/agentic-chat-v2/history-composer.ts`, `apps/web/src/lib/services/agentic-chat-v2/last-turn-context.server.ts`                                                 |
| System prompt                        | `apps/web/src/lib/services/agentic-chat-lite/prompt/build-lite-prompt.ts`, `apps/web/src/lib/services/agentic-chat-lite/prompt/situational-rules.ts`                                                                                                    |
| Skills and domain sensing            | `apps/web/src/lib/services/agentic-chat/tools/skills/`, `apps/web/src/lib/services/agentic-chat/tools/domains/`                                                                                                                                         |
| Admission RPC call                   | `apps/web/src/lib/services/agentic-chat-v2/worker-turn-admission.server.ts`                                                                                                                                                                             |
| Queue wake                           | `apps/web/src/lib/services/agentic-chat-v2/worker-queue-wake.server.ts`, `apps/worker/src/workers/agentic-chat/host/queue-wake-listener.ts`                                                                                                             |
| Tool catalog and surfaces            | `packages/agentic-chat-runtime/src/catalog/` (definitions, `surfaces.ts`, `registry.ts`)                                                                                                                                                                |
| Worker entrypoint and wiring         | `apps/worker/src/chat-worker.ts`, `apps/worker/src/workers/agentic-chat/host/composition-root.ts`, `apps/worker/src/workers/agentic-chat/host/config.ts`                                                                                                |
| Consumer, lease, recovery            | `apps/worker/src/workers/agentic-chat/host/consumer.ts`, `apps/worker/src/workers/agentic-chat/turn/turn-lease.ts`, `apps/worker/src/workers/agentic-chat/host/stalled-recovery.ts`, `apps/web/src/routes/api/cron/agentic-chat-stale-turns/+server.ts` |
| Turn executor                        | `apps/worker/src/workers/agentic-chat/turn/turn-executor.ts`, `apps/worker/src/workers/agentic-chat/turn/execution-control.ts`, `apps/worker/src/workers/agentic-chat/turn/execution-input.ts`                                                          |
| Provider loop                        | `apps/worker/src/workers/agentic-chat/provider/turn-provider.ts`, `apps/worker/src/workers/agentic-chat/provider/turn-phase.ts`, `apps/worker/src/workers/agentic-chat/provider/turn-state.ts`                                                          |
| Model transport                      | `apps/worker/src/workers/agentic-chat/provider/openrouter-client.ts`, `apps/worker/src/workers/agentic-chat/provider/provider-pass.ts`, `apps/worker/src/workers/agentic-chat/provider/stream-tool-calls.ts`                                            |
| Jev tool selection / context finder  | `apps/worker/src/workers/agentic-chat/provider/jev-tool-selector.ts`, `apps/worker/src/workers/agentic-chat/provider/chat-context-finder.ts`, `packages/agentic-chat-runtime/src/context-finder/`                                                       |
| Loop semantics (host-neutral)        | `packages/agentic-chat-runtime/src/loop/` (context-gathering ledger, read memo, tool validation, payload compaction)                                                                                                                                    |
| Tool batch and reads                 | `apps/worker/src/workers/agentic-chat/tools/execution-graph.ts`, `apps/worker/src/workers/agentic-chat/tools/execution-policy.ts`, `apps/worker/src/workers/agentic-chat/turn/read-tool-runner.ts`                                                      |
| Write routing and review             | `apps/worker/src/workers/agentic-chat/provider/write-routing.ts`, `apps/worker/src/workers/agentic-chat/provider/review/`                                                                                                                               |
| Write execution                      | `apps/worker/src/workers/agentic-chat/mutations/`, `packages/shared-agent-ops/src/gateway/`                                                                                                                                                             |
| Streaming                            | `apps/worker/src/workers/agentic-chat/stream/stream-publisher.ts`, `apps/worker/src/workers/agentic-chat/stream/supabase-stream-publisher-adapters.ts`                                                                                                  |
| Finalize and recovery                | `apps/worker/src/workers/agentic-chat/turn/turn-finalizer.ts`                                                                                                                                                                                           |
| Never-fatal side effects             | `apps/worker/src/workers/agentic-chat/effects/` (snapshots, observations, billing, prompt dumps)                                                                                                                                                        |
| Project review workflow              | `apps/worker/src/workers/agentic-chat/workflow/`                                                                                                                                                                                                        |
| Post-turn jobs                       | `apps/worker/src/workers/chat/classificationSweep.ts`, `apps/worker/src/workers/chat/checkpoint/checkpointJob.ts`                                                                                                                                       |

Key tables: `chat_sessions`, `chat_messages`, `chat_turn_runs`, `chat_turn_input_artifacts`,
`chat_turn_events`, `chat_turn_effects`, `chat_tool_executions`, `chat_prompt_snapshots`,
`agentic_chat_execution_observations`, `llm_usage_logs`, `queue_jobs`.

## Invariants

- **The web admits, the worker executes.** Only `apps/worker/src/chat-worker.ts` builds the chat
  composition. The general worker (`apps/worker/src/index.ts`) must never import it. The worker
  never imports web code. Shared logic lives in `packages/agentic-chat-runtime`,
  `packages/shared-agent-ops` and `packages/shared-types`.
- **The input artifact is immutable and untrusted.** The worker decodes the frozen tool surface and
  fails closed. Mutation admission is a security fence, not a convenience check.
- **Persist, then broadcast.** The durable log is the truth. Realtime is only a hint, and every
  client can rebuild a turn from reconcile.
- **Every write is fenced by turn generation and token.** A lost or stale lease aborts the turn
  (`worker_lease_lost`), and the mutation executor checks `isFresh()` before each external write.
  A write that may have happened is reported as "may already be saved", never retried.
- **One acting loop.** There is no turn supervisor, no `declare_turn_contract` gate and no
  contract lane (deleted 2026-10-18). The context-gathering ledger, validation repair, the
  batch reviewer and `request_turn_clarification` cover those jobs.
- **Side effects never decide the outcome.** Observations, snapshots, billing and research capture
  are attempted and reported, but cannot change the terminal status.
- **Post-turn work never blocks a turn.** Titles, summaries and checkpoint capture run from
  scheduler sweeps with per-session dedup keys.

## Landmines

- **Leases have tight timings.** Renew every 15 s, stale at 45 s, expired at 90 s, worker
  self-fence at 60 s, hard cap 360 s, unleased rule 420 s. `validateAgenticChatTurnLeaseTimingV1`
  and a drift test pin them, as do Railway `drainingSeconds = 90` in `railway.chat.toml` and
  `apps/worker/src/workers/agentic-chat/host/shutdown-budget.ts`. Change them together or not at all.
- **Jev is a stateless ranker.** Each call picks or ranks something for one turn and keeps no
  state between turns. Conversation behavior belongs to the chat model. Never write "Jev" in
  user-facing copy.
- **Never classify language with regex.** Do not decide intent, write-vs-read or domain from
  message text. The old regex surface selection is what leaked turns onto the dead engine. Meaning
  arrives through tool arguments, Jev's structured answers, `type_key`s or explicit UI actions (see
  the rule in `AGENTS.md`).
- **Model choice lives in code.** The acting model comes from `AGENTIC_CHAT_OPENROUTER_MODEL`
  (required) with the provider order in `host/config.ts`. The reviewer uses a code default chain in
  `host/bootstrap.ts` and refuses to start if it would equal the acting model. Don't pin models
  with env vars to "fix" a run. A pin drops the fallbacks.
- **Live validation costs money.** `pnpm agentic:prod-battery`, `pnpm --filter @buildos/web
test:agentic*` and anything else that calls a real model need DJ's explicit approval for each
  run. Use `--preflight-only`, unit tests and local prompt dumps first (procedure:
  [agentic-chat-gate.md](../testing/agentic-chat-gate.md)). Tests sign in only as the BuildOS Test
  account ([TEST_ACCOUNTS.md](../testing/TEST_ACCOUNTS.md)).
- **Debug with prompt dumps.** Set `AGENTIC_CHAT_LOCAL_PROMPT_DUMPS=true` and run
  `pnpm --filter @buildos/worker dev:chat` to get exact request bodies in the worker's gitignored
  `.prompt-dumps` folder (`latest.md` is the newest). The DB prompt snapshot shows only the
  initial pass.
- **Structural moves must not change provider bytes.** Refactors in `provider/` must keep the
  request JSON, prompt text, tool order, hashes and usage accounting identical. Prepared-prompt
  hits depend on those hashes.
- **Admission is latency-critical.** Its reads run in parallel on purpose (serial reads once cost
  ~2.4 s). Don't add awaited round trips before the admission RPC.
- **Misleading folder names.** `agentic-chat-v2` is the current web admission code despite its
  name; `agentic-chat/` holds only web adapters, domain sensing and skills. `/lab/chat` (`apps/web/src/lib/server/thread-chat/`) is a
  replay sandbox, not production chat.

## Related docs

- Worker folder map and module ownership:
  [apps/worker/src/workers/agentic-chat/README.md](../../apps/worker/src/workers/agentic-chat/README.md)
- Web admission boundary:
  [apps/web/src/lib/services/agentic-chat-v2/README.md](../../apps/web/src/lib/services/agentic-chat-v2/README.md)
- Runtime package: [packages/agentic-chat-runtime/README.md](../../packages/agentic-chat-runtime/README.md)
- Client package: [packages/agentic-chat-client/README.md](../../packages/agentic-chat-client/README.md)
- Review workflow lane:
  [apps/worker/src/workers/agentic-chat/workflow/README.md](../../apps/worker/src/workers/agentic-chat/workflow/README.md)
- Lease design and failure table: [AGENTIC_CHAT_TURN_LEASES_2026-09-23.md](./AGENTIC_CHAT_TURN_LEASES_2026-09-23.md)
- Context finder design: [CONTEXT_FINDER_2026-09-22.md](./CONTEXT_FINDER_2026-09-22.md)
- Turn cards and carry: [THREADS_IN_REAL_CHAT_2026-11-05.md](./THREADS_IN_REAL_CHAT_2026-11-05.md)
- Live validation: [docs/testing/agentic-chat-gate.md](../testing/agentic-chat-gate.md)
- History: [worker migration summary](./AGENTIC_CHAT_WORKER_MIGRATION-SUMMARY.md),
  [audits summary](./AGENTIC_CHAT_AUDITS-SUMMARY.md), and the archived 2026-09-02
  [turn-executor audit](../archive/docs/technical/reviews/AGENTIC_CHAT_TURN_EXECUTOR_AUDIT_2026-09-02.md)
  this doc replaces
