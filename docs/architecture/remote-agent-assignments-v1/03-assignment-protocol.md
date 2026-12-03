<!-- docs/architecture/remote-agent-assignments-v1/03-assignment-protocol.md -->

# 3 · Assignment protocol and durable state

**BuildOS is authoritative for the assignment. The paired runner is authoritative for what it observed on the Mac.** The host can report process exit or a provider result. The server authorizes transitions, stores them before acknowledging, and distributes the result to eligible clients. No cloud worker blocks waiting for the laptop.

## Submission and delivery

Proposed additive interface. Keep current goal-based callers on their existing contract. For a new version of admission, the phone sends a client-generated idempotency key and this body. IDs are illustrative.

```json
{
	"version": 1,
	"prompt": "Read these two interview notes. Which angle should I develop?",
	"project_ids": ["9takes"],
	"target": { "connection_id": "macbook-ollama", "model": "editorial-local" },
	"context_refs": [
		{ "note_id": "interview-a", "revision": 4 },
		{ "note_id": "interview-b", "revision": 2 }
	]
}
```

Only the prompt is typed. Project and connection come from the UI. Model override and note selection are optional. Accept exactly one of inline `prompt` and `prompt_ref`. Preserve exact accepted text and attachments under an access-controlled immutable revision. Validate uploaded reference owner, size and digest. If effective model capacity cannot fit the prompt, tool definitions, reference material and reply allowance, return “Input too large for this connection,” retain the draft, and offer removal of optional context or an explicit revision/target change. A user-visible goal or likely output can be stored separately with provenance. It is never execution authority.

```mermaid
sequenceDiagram
  actor U as Phone
  participant B as BuildOS
  participant M as Mac runner
  participant A as Adapter
  U->>B: Send prompt with idempotency key
  B-->>U: 202 with assignment ID and queued snapshot
  M->>B: Outbound claim, device identity and available connection
  B-->>M: Grant, input ref, generation, expiry, limits
  M->>M: Persist launch intent
  M->>A: Start exact request once
  A-->>M: Started, native identifiers if available
  M->>B: Started and observed progress events
  U->>B: Optional steer, answer, or Stop
  M->>B: Renew and fetch commands
  M->>B: Command receipt, final output and terminal evidence
  B->>B: Commit result, transition, activity and notification outbox
  B-->>U: In-app completion and authorized result link
```

## Endpoints and ownership

All paths in this table are proposed, except the existing agent-runs route family. A version discriminator or a dedicated route can implement the new admission semantics.

| Caller      | Operation                                                                                         | Invariant and response                                                                                                                                                                                                                                                                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phone       | Versioned admission in `/api/agent-runs`                                                          | Authenticate user and verify project policy, context revisions, grant, data destination and capacity. One transaction creates the assignment, immutable input reference and remote dispatch ticket. Return 202, ID, revision and current state. Same actor + key + canonical request digest returns the same assignment. Changed content with the same key returns 409. |
| Mac         | `POST /api/runner/v1/claims`                                                                      | Authenticated long poll for this device’s eligible tickets. Claim atomically increments generation, binds connection and lease, enforces one executing job per host and returns a short-lived attempt credential. No work returns 204. Persist a claim request ID so a lost reply is recoverable by the same host.                                                      |
| Mac         | `POST /api/runner/v1/runs/{id}/renew`                                                             | Require matching device, assignment, grant and live generation. Return lease timing, pending commands and server cursor. Expired ownership returns a typed conflict. Renewal updates contact and never extends hard execution or approval deadlines.                                                                                                                    |
| Mac         | `POST /api/runner/v1/runs/{id}/events`                                                            | Batch typed reports by producer sequence. Dedupe by run/generation/event ID. Accept only legal transitions from the correct actor. For a gap return the next expected sequence; re-send from the local journal. Commit durable server sequence and return an acknowledgement.                                                                                           |
| Phone / Mac | Existing controls extended with command IDs; Mac posts `/commands/{command_id}/ack` under its run | Store actor, target generation, expected run revision and exact payload. A receipt records received, applied, rejected or expired. Repeated commands return the earlier outcome. Late acknowledgements settle only their own command.                                                                                                                                   |
| Mac         | Terminal report plus inline reply or finalized scoped artifact reference                          | Validate size, ownership, digest and result reason. In one transaction bind the result, settle the attempt, project run state, append event, and enqueue notification. Replayed terminal event returns the original receipt. Stale attempts may submit quarantined evidence through restricted reconciliation.                                                          |
| Phone       | Read assignment, project activity snapshot and replay after cursor                                | Authorize the viewer and scope at read time. If the cursor aged out, return a full scoped snapshot plus a new cursor. Persist pending events or subscribe from that cursor to cover the snapshot/subscription race.                                                                                                                                                     |

Example Mac event before BuildOS adds its sequence and receipt time:

```json
{
	"v": 1,
	"run_id": "assignment-42",
	"generation": 1,
	"event_id": "evt-3",
	"producer_seq": 3,
	"kind": "reply_ready",
	"payload": {
		"result_ref": "reply-42",
		"finish": "completed",
		"evidence": { "adapter": "ollama", "terminal_frame": true, "done_reason": "stop" }
	}
}
```

Here the runner has already staged the private reply bytes. `result_ref` resolves only within this attempt. A compatible Codex terminal report instead includes the scoped thread/turn identity and observed turn status. The finalizer treats `reply_ready` as a terminal submission only with verified final provider evidence and complete output. Generating text, tool requests, disconnects and an arbitrary model sentence cannot produce a completion receipt. Protect raw result bodies from incidental publication in tile feeds. Native provider IDs are scoped by connection. Use run-scoped channels and server-issued opaque links rather than accepting provider-supplied URLs.

## State and supervision

| Dimension           | Values or rules                                                                                                                                                                                                                                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Assignment          | Accepted → queued → running → completed, partial, failed or cancelled. A live attempt can enter needs_input, then return to running on an applied answer. Paused or unstarted work can end by cancellation or deadline. Surface a reason on every terminal outcome. Terminal rows never reopen. A deliberate rerun has a linked new run ID. |
| Attempt             | Claimed → launch intent → started → exited, or lost. Launch intent is journaled before any provider request. If it is unknown whether launch occurred, do not spawn another process or repeat inference automatically.                                                                                                                      |
| Contact             | Device presence, attempt heartbeat and last observed progress are three timestamps. “No current contact” overlays the last confirmed run state. A late heartbeat cannot revive an expired generation.                                                                                                                                       |
| Control             | Requested → received → applied / rejected / expired. Stop blocks new privileged work and takes precedence over steer/resume. A completed result can coexist with outstanding cleanup.                                                                                                                                                       |
| Outcome uncertainty | A lost reply, unknown provider exit or ambiguous external action receives an explicit reason and reconciliation obligation. The UI may close an attempt as partial or failed with an uncertainty reason. It never infers that remote compute ended.                                                                                         |

**Provisional pilot values.** Renew every 15 s; show stale contact after 45 s; runner stops new actions after 60 s since the send time of its latest acknowledged renewal; server expires at 90 s. Apply a conservative clock including sleep, and recheck authority at wake. A queued prompt expires after 1 h; a default active budget of 10 min includes a 2 min maximum wait for a single approval. A healthy but quiet model triggers a progress warning after 2 min and still faces the absolute cap. Long polls use bounded duration and backoff with jitter. These are starting values for measurement. Existing BuildOS **chat** lease constants provide precedent; its stale-stop behavior cannot prove the status of a sleeping external Mac. [Existing chat lease design](../AGENTIC_CHAT_TURN_LEASES_2026-09-23.md)

## Storage and compatibility

Keep one canonical user-facing run and project result. Add device, connection, grant, remote dispatch ticket, attempt, immutable input/context snapshot, ordered event, control receipt and result/outbox records as needed. Model them as relations or extensions to existing tables after inspecting their constraints. Keep raw completions out of shared project logs. Put uniqueness constraints on admission key, ticket claim, event ID and producer sequence within generation, result per assignment, command ID and notification delivery key. Idempotent replay with different bytes is a conflict.

Existing dispatch creates a run and a local worker job atomically. Introduce an execution-target discriminator and remote admission transaction. Before enabling writes, prove the cloud agent worker, stranded-run sweep and resume/cancel paths cannot schedule a remote run for native execution. Current capacity is three active runs per user, including parked states. For the pilot, count top-level queued remote assignments against the existing shared cap, bound one executing assignment per Mac, and display a capacity message. Revisit whether an offline device should reserve a slot after collecting queue-starvation evidence. Keep existing local-run behavior covered by regression tests. [Admission](../../../apps/web/src/lib/server/agent-runs/dispatch.ts) · [Current route](../../../apps/web/src/routes/api/agent-runs/+server.ts) · [Worker fence](../../../apps/worker/src/workers/agent-run/agentRunLifecycle.ts) · [Recovery sweep](../../../apps/worker/src/workers/agent-run/agentRunStrandedSweep.ts)
