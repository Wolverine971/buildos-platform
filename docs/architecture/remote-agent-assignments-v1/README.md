<!-- docs/architecture/remote-agent-assignments-v1/README.md -->

# Remote assignments v1 · One Mac, two connections

Research and implementation proposal · December 2, 2026

**From a BuildOS project on your phone, pick Codex or Ollama on your Mac, type a prompt, and tap Send.** BuildOS keeps the exact prompt and queues the assignment. The Mac runs it when available. You can close the phone, return to the project later, and open the saved reply. The assignment remains yours even if the phone disconnects, the agent exits, or the Mac goes to sleep.

```mermaid
flowchart LR
  P["Phone · 9takes project"] -->|"Prompt + destination"| B["BuildOS · durable assignment"]
  M["BuildOS for Mac · paired runner"] -->|"Claim and renew over outbound HTTPS"| B
  M -->|"Private stdio"| C["Codex App Server"]
  M -->|"Loopback HTTP"| O["Ollama · installed model"]
  C -->|"Turn outcome"| M
  O -->|"Final response"| M
  M -->|"Reply and receipt"| B
  B -->|"Project activity + notification"| P
```

## Review packet

| Read                                                                          | Question it answers                                                                              |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [1. Mac installation and pairing](01-mac-install-and-pairing.md)              | What do I install, what do I authorize, and what survives a closed window or reboot?             |
| [2. Codex and Ollama](02-codex-and-ollama.md)                                 | How are connections discovered? Which facts and controls can each adapter truthfully report?     |
| [3. Assignment protocol](03-assignment-protocol.md)                           | Who owns each transition? Where are prompts, leases, events and results recorded?                |
| [4. Phone and project experience](04-phone-and-project-experience.md)         | What does DJ see from Send through completion, including offline and permission-denied cases?    |
| [5. Permissions and failure recovery](05-permissions-and-failure-recovery.md) | Which party can do what, and what happens when a stop or a result acknowledgement is lost?       |
| [6. Delivery plan and reviewer brief](06-delivery-plan-and-review.md)         | What is already present in BuildOS? What should be built first, tested, challenged, or deferred? |

## Proposed pilot boundary

- One paired, signed-in Apple Silicon Mac owned by the dispatcher. One Codex CLI connection and one local Ollama service, with individually selectable installed models. The UI works with either one configured. Existing provider installations and credentials remain independently managed.
- Start in a single owner-controlled project. The result is an owner-private assignment reply accessible inside that project. Explicitly selected note revisions can supply identical context to either provider. First delivery is responsive BuildOS web on the phone. Authenticated in-app completion is required. System push is opt-in and depends on the client and platform.
- Pin the exact prompt and selected connection. Goal, expected output, model override and additional context are optional. Future enrichment is advisory and can run only in a destination already authorized to receive the prompt.
- The default proof is a read-only comparison of two notes. Codex can support same-turn steering and a bounded approval flow after the adapter passes its control tests. Ollama can answer plain text without an agent tool loop. Saving the reply to the assignment is a BuildOS operation. Repository writes, unrestricted commands, project-wide publishing, new model downloads, alternate accounts, new providers and cross-project disclosure are independent extensions.
- The protocol carries project IDs as a set. Pilot admission accepts exactly one and returns an explicit unsupported-scope response for more. The [earlier cross-project design](../REMOTE_AGENT_ASSIGNMENTS_2026-12-02.md) covers the later authorization work.

## What the numbers mean

**Confidence** is my estimate, in five-point increments, that a design choice will survive the pilot substantially intact. It is engineering judgment, not a measured success rate. **Risk** rates the consequence of an incorrect choice: 1 is local and reversible, 3 can lose or misreport a run, 5 can disclose data, double-execute work, or misrepresent access. The last column identifies the evidence that would change the score.

| Decision                                                         | Confidence | Risk / 5 | Basis and remaining evidence                                                                                                                                  |
| ---------------------------------------------------------------- | ---------: | -------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project + exact prompt + target connection is the user contract  |        95% |        2 | Direct user requirement. Try two destinations with the same prompt.                                                                                           |
| Outbound Mac claims and a durable BuildOS result                 |        90% |        4 | Existing agent-run admission and leases are precedents. Interrupt the connection at every acknowledgement boundary.                                           |
| Discover Codex and drive a turn over private stdio               |        90% |        3 | Official protocol plus the installed binary’s exported schema. Exercise signed-app launch and a real turn.                                                    |
| Discover local Ollama and save a streamed text reply             |        90% |        2 | Documented list, show and chat interfaces. Run against two installed versions and malformed or interrupted streams.                                           |
| Signed per-user companion and login helper                       |        80% |        3 | Apple supports the mechanism. Confirm behavior on a clean Mac through login, approval, lock, sleep and update.                                                |
| Existing user credentials usable by a restricted Codex helper    |        60% |        5 | Account availability, config isolation and product eligibility are separate questions. Prove the exact distribution and credential path.                      |
| Guarantee local-only Ollama inference for a user-managed service |        60% |        5 | Loopback can route to a cloud model. Verify the server’s effective cloud-disable policy or constrain inference egress before offering a local-only guarantee. |
| Prove remote teardown after sleep, crash, or lost contact        |        55% |        5 | Generation fencing protects BuildOS state. Validate actual process exit separately; preserve uncertainty when unobservable.                                   |
| Reliable locked-phone push on every pilot client                 |        60% |        2 | Existing transports help. Test enrollment, OS settings, delivery and deep links per client. Durable inbox remains available.                                  |

**Evidence boundary.** On the research Mac, the arm64 Codex CLI reported `0.171.0-alpha.13.2`. Its offline schema export succeeded. The Ollama CLI and app were absent from the PATH and standard locations checked. No model was invoked, external account inspected, app installed, or end-to-end run performed. Vendor behavior is sourced in the relevant chapters. Timings, caps, routes, screens and new storage below are proposed unless explicitly labeled existing.
