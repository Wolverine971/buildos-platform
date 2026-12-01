<!-- apps/web/docs/features/CHAT_RUNTIME_HISTORY-SUMMARY.md -->

# Chat Runtime History: Summary

Covers the archived chat docs: `features/chat-system/` (v1), the 2026-08 long-form
`features/agentic-chat/README.md` and `TOOL_API_MAPPING.md`, the June to August 2026 chat audits
in `technical/audits/`, and the subagent and layer-taxonomy proposals in
`technical/architecture/`. Originals are in `docs/archive/apps/web/docs/`.

## What it was

1. **Chat system v1 (Oct 2025).** A chat modal built on a "progressive disclosure" pattern: load
   abbreviated context first, fetch detail through tools on demand (it claimed ~72% fewer
   tokens). Tool writes went through the app's own API endpoints so chat and UI shared one path.
2. **Agentic chat v2 in the web app (2026 to September).** `AgentChatModal` streamed from
   `POST /api/agent/v2/stream`: a web-side stream orchestrator ran the LLM and tool loop, with a
   lite prompt builder, a discovery "gateway" tool surface, and a turn-observability writer.
3. **Audit waves (June to August 2026).** Harness quality, search eval, read-tool
   parallelization, speed, prompt quality, correctness and cost, research capability, deep
   research v0.1, minimize-to-notification, and post-mutation refresh. Their fixes shipped; each
   archived file records findings and the reasoning behind them.

## What replaced it

- Turns run on the **dedicated chat worker** (`apps/worker/src/workers/agentic-chat/`). The web
  app only admits them (`POST /api/agent/v2/turns`) and renders the stream.
- The tool catalog and loop rules moved to `packages/agentic-chat-runtime`. The client core used
  by web and mobile lives in `packages/agentic-chat-client`.
- The web SSE stream route, stream orchestrator, and turn-observability writer are deleted.

## What's still true

- The design ideas carried over: load context lazily and expand through tools; writes go through
  reviewed, authorized paths; reads can run in parallel and writes run in order.
- Start from [the current map](./agentic-chat/README.md), not the archive, for anything you
  build.
- Pen-test findings and the regression kit are still live in `features/agentic-chat/`.
