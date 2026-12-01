<!-- apps/web/src/lib/services/agentic-chat/README.md -->

# Agentic Chat web host

This tree contains the web host's remaining responsibilities: web-only service adapters, external account and MCP integration, dynamic domain sensing, and skill content used during admission. Every chat turn executes on the dedicated chat worker; the old synchronous SSE runtime was removed in the 2026-09-04 one-engine cutover. End-to-end map: [docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md](../../../../../../docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md).

The `tools/core/executors` classes are host adapters around authenticated web services; they are not the canonical tool catalog. Catalog consumers must import `@buildos/agentic-chat-runtime/catalog`, and shared deterministic behavior must import its public runtime subpath rather than a forwarding file in this tree.

New queued execution behavior belongs in the dedicated worker. Keep web authentication and per-request capability discovery here, while keeping portable definitions and policy out of the application boundary.
