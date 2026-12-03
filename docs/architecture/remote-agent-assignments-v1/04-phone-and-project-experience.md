<!-- docs/architecture/remote-agent-assignments-v1/04-phone-and-project-experience.md -->

# 4 · Send from the phone and find the result in the project

**The first screen is the project the user is already looking at.** On the 9takes project, tap **Ask an agent**, choose a connection, enter the prompt and tap **Send**. The selected project is visible above the prompt. This example follows one assignment; the user can repeat it on another connection and compare two independently saved replies.

## Example walkthrough

| Moment          | Phone or project surface                                                                                                                   | What has actually happened                                                                                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compose         | 9takes · Codex / DJ’s MacBook · Work account. Prompt field and optional “Include notes.” Show a short account/data-destination label.      | Picker has a cached list of owner-authorized connections with last contact. Selecting a project associates the assignment. It discloses only the context explicitly included or allowed by grant. |
| Send            | “Queued for DJ’s MacBook.” Show assignment link immediately. A double-tap or lost response can be retried.                                 | BuildOS has durably recorded the exact prompt, refs and destination once. A sleeping device stays queued. The user can leave the app.                                                             |
| Claim           | “Starting Codex on DJ’s MacBook.”                                                                                                          | Mac owns a current attempt. Provider startup is pending. Avoid describing this as reading files or drafting.                                                                                      |
| Execute         | “Working” on the project tile. Detail shows last observed step, elapsed time, selected notes and any visible output so far.                | The provider has accepted the turn/request. If no progress signals exist, display “Waiting for Ollama · last contact 8 s ago.”                                                                    |
| User input      | When supported, show an exact question or approval with target and expiry. After an answer show “Sent” until receipt.                      | A command records the answer with its question/approval ID. A redirect never modifies the original prompt. Unsupported steering becomes a clearly labeled follow-up after the run settles.        |
| Finish          | “Reply ready” in project activity and owner inbox. Tapping opens the answer beside the prompt and sources. The tile’s working count drops. | Result and terminal event committed. An opt-in push is sent from the outbox. A missed push or reconnect still resolves to the same result.                                                        |
| Return tomorrow | Open 9takes → Activity → the assignment. The reply, prompt, source revisions, connection, outcome and timestamps are available.            | Read permission is checked again. A result stays private to its owner in v1. The owner can explicitly save a project document through a future or existing, separately authorized save action.    |

### Same prompt, different Mac destinations

```text
9takes                              2 working
  Compare interview angles          Codex · MacBook      Reading supplied notes
  Compare interview angles          Ollama · MacBook     Writing a reply

Later
9takes                              1 working
  Compare interview angles          Codex · MacBook      Working
  Compare interview angles          Ollama · MacBook     Reply ready   [Open]
```

A tile counts distinct active assignment IDs. A device heartbeat, new step, steer or retry adds zero to the count. Aggregate “Needs you” separately. Preserve the existing desktop history cue and tile order so a live job does not rearrange the user’s workspace. Scrolling a parent folder reveals its authorized descendant assignments. In the pilot each assignment has exactly one project; deduplicating by run ID also works for later multi-project projections.

## Surface and delivery contract

- **Composer.** A plain reply is a complete outcome. No goal or output form. If a model is missing or unauthenticated, show the repair on its connection and keep the draft. An offline but enrolled Mac can accept a queued assignment subject to its start deadline. Show the user when it expires.
- **Detail.** Show evidence with a source (runner, provider, user, or BuildOS). For Codex show verified native-session controls where available. For Ollama show saved reply and follow-up. A user with the wrong device or without native-session access can still read their BuildOS result where authorized.
- **Liveness.** On first load fetch the scoped snapshot, then replay/subscribe. On reconnect reconcile even when the latest UI state appears complete. A low-frequency poll covers a broken realtime path. Show both last device contact and last progress when waiting gets long.
- **Notifications.** Stream progress in the open view. Persist questions/approvals and terminal outcomes in an owner-only activity inbox. Deduplicate one logical notice per run/terminal event/recipient/channel. Device permission and OS transport determine whether a push arrives; opening the project must succeed even if push was refused or the app was closed. Default lock-screen copy is “Your BuildOS assignment has an update.” Push contains an opaque link. Check access again when opened.
- **Shared project privacy.** For v1, only the owner-dispatcher sees the assignment indicator and private result within the project. Other members receive neither the count nor title, result, machine name, native link or push. Losing access to a referenced project blocks project-surface reads and sharing until authorized reconciliation.
- **Error recovery.** Distinguish “Waiting for Mac,” “Sign in on Mac,” “Model changed,” “Input too large,” “Stop requested,” “Stopped listening,” “Finished with a partial reply,” and “Outcome unconfirmed.” On a recoverable error show the actual available action. Starting again after an ambiguous effect is an explicit user decision.

## Implementation surfaces and acceptance

Start with the responsive web project and existing Agent Run detail/realtime service. Native Expo project views can use the same endpoints and notification targets once their route handling is tested. Existing browser-push and Expo delivery code are integration points; their presence alone does not establish assignment notification coverage. [Existing live run feed](../../../apps/web/src/lib/services/agentRunsRealtime.service.ts) · [Run notification bridge](../../../apps/web/src/lib/services/agent-run-notification.bridge.ts) · [Project desktop](../../../apps/web/src/lib/components/projects/desktop/ProjectDesktop.svelte) · [Browser push](../../../apps/web/src/lib/services/browser-push.service.ts) · [Expo transport](../../../apps/worker/src/workers/notification/expoPushAdapter.ts)

On a real phone, submit on cellular while the Mac is on a different network. Close the phone before claim, finish on the Mac, reopen the project and verify the result identity, source notes and exactly one visible completion. Repeat with push denied, foreground realtime disconnected, the Mac asleep, and an unauthorized second account. In fixture tests target tile updates within 3 s of server commit on a healthy foreground connection. Capture measured latency distributions separately for provider startup, execution and push; use no end-to-end model latency promise for the pilot.
