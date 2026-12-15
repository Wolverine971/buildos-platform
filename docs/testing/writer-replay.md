<!-- docs/testing/writer-replay.md -->

# Writer replay

See the [December 14 handoff](chat-review-2026-12-14/README.md) for the
[saved writer inputs](chat-review-2026-12-14/writer/inputs.json),
[replies and grades](chat-review-2026-12-14/writer/results.json) and later Cedar House findings.

Exercise seven fictional writing requests without signing in to BuildOS or contacting a database.
Use this to inspect what the actor actually receives and to compare two revisions.
Use only the synthetic fixtures. Do not copy customer text, session exports or credentials into captures.

## Findings from the first two approved runs

The first run compared the baseline at `74ebaf327` with the first revision.
Each version got one answer per case. The second run sampled only the three remaining misses.
Both used GPT-5.6 Luna at low effort through a ChatGPT login in Codex. This is a small-model
proxy. It has no measured equivalence to the production DeepSeek actor.

| Case | Before | First revision | Targeted recheck | What the replay demonstrated |
| --- | --- | --- | --- | --- |
| Story skill at launch | Miss | Miss | Pass | The host came after the ferry and bread. The recheck dropped the invented island-wide impact. |
| Recall after five exchanges | Miss | Pass | — | All 4,749 source characters reached the actor. It kept the two contributors and their jobs distinct. |
| Factual rewrite | Miss | Miss¹ | Miss | The actor changed “photographed” to “found”. The recheck also changed the qualification about damage into a question about origin. |
| Save and explain | Pass | Pass | — | Following a simulated successful edit, the answer confirmed it and explained loan counts. Separate worker tests cover a partially provable save. |
| Portuguese over English | Pass | Pass | — | The reply used Portuguese and kept the English quote. Both answers focused on a clipped line elsewhere. |
| Product facts | Miss | Pass | — | Correct founder, free status, limits and length. The actor interpreted “scripts” as code. |
| Existing project | Miss | Miss | Pass | The first edit stopped unwanted creation. The recheck also suggested continuing in the named project. |
| **Reviewed** | **2/7** | **4/7** | **2/3** | **No full-suite rerun after tuning.** |

¹ The same-model grader scored the first revision 5/7. Inspection overturned the factual pass.
“Then” imposed a sequence, and finding a sail is a different action from photographing one.
Two other negative verdicts quoted evidence with extra punctuation and also failed the literal checks.

The paired run used 227,978 input tokens (18,688 cached) and 3,224 output tokens.
The targeted run used 53,566 input tokens (9,344 cached) and 861 output tokens.
These are subscription usage receipts. No dollar conversion is inferred.

After these runs, the prompt started asking for source verbs and uncertainty statements verbatim.
The grader now needs a separate passage of evidence for each annotated claim. The Portuguese fixture
uses intact loan records, and the product fixture specifies nonfiction video scripts. Those changes
have offline coverage only. Capture both sides again with identical fixtures for the next comparison.

## What is exercised

```mermaid
flowchart LR
    A[Seven synthetic cases] --> B[Web admission and history]
    B --> C[Validated turn artifact]
    C --> D[Worker request builder]
    D --> E[Real selector with fixed Jev scores]
    E --> F[Turn rules and selected schemas]
    F --> G[Free capture]
    G -. per-run approval .-> H[Luna acting pass]
    H --> I[Luna rubric and literal checks]
```

| Surface | Admitted → selected | Selection inputs |
| --- | --- | --- |
| New project | 4 → 4 | Jev skips this surface. Clarification and project, goal and task creation stay available. |
| Global | 71 → 1 | All scores at 0.01. Only clarification remains. |
| Project, chat rewrite | 83 → 1 | Same scores. The actor needs the source in the messages. |
| Project, save | 83 → 10 | Both the write commission and document update score 0.95. The update brings in reads and the proposal tool. |

The selector normally sees the current request, up to six prior user or assistant messages, focus
and the candidate catalog. A relevance score of 0.30 admits a schema. The write commission uses
0.50 for both the current request and the relevant mutation. An admitted schema alone gives no
permission to write. This pass adds document lookups to the supporting reads for attaching a
document to a task. Neither threshold changed. Jev itself was never contacted. These counts
measure the consequences of fixed decisions, not classifier accuracy or latency.

Web admission uses in-memory data, preconfigured account facts and the real prompt builder.
The save case injects a successful result into the worker continuation. Codex receives the
role-labelled messages and selected tool schemas as data. It returns one reply or next tool name.
No BuildOS tool is executed. The rubric is withheld from the actor. In a comparison, A and B swap
positions across cases and the grader receives no version labels. Code verifies literal quotes,
answer shape, word limits and source retention. Semantic judgment can still be wrong.

The launch check covers the same session through follow-up. A header label, a new session in
the same project, localized server receipts and the database's cross-turn retry strip remain
outside this replay. Source retention applies to the latest substantial user message of 500 to
24,000 characters in the fetched history window, 16 messages by default.

## Run locally

From the repository root, these commands are free. Capture runs two focused Vitest cases
sequentially and prints a private temporary folder with `admitted.json` and `requests.json`.
Preserve a capture before changing code and capture the revision in another folder.

```sh
node --test scripts/writer-replay-score.test.mjs
node scripts/writer-replay.mjs --capture
node scripts/writer-replay.mjs --preflight-only "$beforeDir" "$afterDir"
```

Preflight checks the local Codex login and prints the scope. For a three-case recheck, pass just
the revised folder to preflight. Each live invocation needs separate explicit approval under
[the repository rules](../../AGENTS.md), including scope, model and the last measured usage.
There is no OpenRouter or API-key fallback. The runner pins Luna, disables external tools and
runs in an empty read-only working directory. It never automatically reruns a failed case.

| Approved scope | Command | Maximum Codex invocations |
| --- | --- | --- |
| Paired comparison | `node scripts/writer-replay.mjs --run-codex "$beforeDir" "$afterDir"` | 14 actors + 2 graders |
| Opening, facts and existing project | `node scripts/writer-replay.mjs --recheck-codex "$afterDir"` | 3 actors + 1 grader |

The runner prints the directory for per-call outputs, schemas, token receipts and `report.json`.
Inspect the actual replies before accepting a score. Keep any comparison on one fixture and grader version.
