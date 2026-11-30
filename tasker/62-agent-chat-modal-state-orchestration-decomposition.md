<!-- tasker/62-agent-chat-modal-state-orchestration-decomposition.md -->

# 62 — Agent Chat modal state/orchestration decomposition

> **Status 2026-11-28 — OPEN (P3).** Woken by DJ as Part 3 of [tracker 173](173-giant-files-split.md), a Codex run, after the project loop worker and `DocumentModal`. The modal is 3,695 lines today. Finish the investigation below and write it here before moving code. The PR waits for DJ's click-through before merging.
>
> **Status 2026-11-25 — PARK (P3).** Still not done: `AgentChatModal.svelte` grew to 3,651 lines (21 commits since 10-04). Small pieces did move out (history, URL, pending-change, capture-receipts controllers, 10-18..10-26) and the chat core moved to `packages/agentic-chat-client` for mobile, but subscription/lifecycle orchestration still lives in the modal. Wake: a modal change gets hard to land.
>
> **Audit 2026-10-04 — PARKED.** Never started. `AgentChatModal.svelte` grew from ~2,990 to 3,365 lines
> after 08-25. No controller has been extracted since June; later chat UI work (leases, live preview,
> shared-doc cards) kept landing in the modal.
> **Left:** the whole refactor. Users won't see it, so pick it up only when a modal change gets hard to land.
> **Priority:** P3. **Recommend:** park.

**Created:** 2026-08-25

**Status:** Open

**Priority:** P2
**Type:** Frontend simplification investigation

## Why this exists

The queue-first UI change found the same worker status copy in three places. That copy is now one
shared projection, but `AgentChatModal.svelte` still owns a large amount of subscription, lifecycle,
attachment, parked-session, keyboard, and worker-state orchestration. The required Svelte analyzer
reported no errors, but it flagged many state mutations inside effects plus mutable `Map`/`Set`
instances. Those are existing risks, especially during queued → running → terminal transitions.

## Investigation

- Inventory which state belongs to rendering, worker-turn adoption, session lifecycle, attachments,
  parked-chat lifecycle, keyboard behavior, and agent-run fallbacks.
- Extract one boundary at a time into testable `.svelte.ts` controllers with explicit inputs/events.
- Replace effect-driven synchronization with derived state only where behavior is provably preserved.
- Evaluate `SvelteMap`/`SvelteSet` for collections whose mutations should be reactive; retain plain
  collections where they are intentionally nonreactive and document that decision.
- Add a transition fixture covering waiting, processing, reconnect, cancel, and terminal hydration.

## Acceptance criteria

1. The modal becomes primarily composition/rendering rather than transport orchestration.
2. Queued/running copy and status projection have a single source of truth.
3. No new API calls or Realtime subscriptions are introduced.
4. Svelte autofixer, full Svelte check, and the worker UI transition fixture are clean.
5. Each extraction lands independently with behavior-preserving tests.

## Non-goals

- A visual redesign of the chat.
- Replacing Supabase Realtime.
- A one-shot rewrite of the modal.
