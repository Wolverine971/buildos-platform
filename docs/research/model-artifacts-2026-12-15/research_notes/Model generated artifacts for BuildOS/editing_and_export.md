# Editing and exporting model-generated HTML artifacts (state as of 2026-12-15)

Scope: (A) letting a user talk about an existing single-file HTML artifact and tweak it, (B) converting an artifact into a slideshow, a PowerPoint file, or a PDF. Target stack: SvelteKit on Vercel (serverless), a long-running Node worker on Railway, a cheap model such as DeepSeek doing the edits.

Reading notes for the report writer:
- "Cited Findings" are facts with a source. "Inferences" are my own reasoning, including all cost arithmetic and all recommendations.
- Items marked "(search summary)" came from a search result digest and the underlying page was not opened. Treat them as lower confidence.
- No paid API was called. All prices are read from public pricing pages on 2026-12-15.

---

## A1. How do existing products apply model edits to existing code, and which edit format is most reliable for weaker models?

### Takeaway
Every serious product ends up with two paths: a small targeted edit (exact string search and replace) and a full rewrite, with the full rewrite as the safety net. For a cheap model, Aider-style search/replace blocks are the best-evidenced targeted format (DeepSeek models produce well-formed blocks 97 to 99.6 percent of the time on Aider's benchmark), and whole-file rewrite is the standard fallback that Aider itself recommends when a weaker model keeps failing.

### Cited Findings

**Claude artifacts (update vs rewrite)**
- Claude's artifact tool has distinct `create`, `update`, and `rewrite` commands. `update` is a targeted string replacement with strict matching, `rewrite` regenerates the whole artifact for substantial changes (observed from network traffic by a third party). [HyperDev](https://hyperdev.matsuoka.com/p/claudeais-quiet-revolution-in-artifact)
- `update` takes an `old_str` that must be found in the file and a `new_str` that replaces it. The documented rule is that `old_str` must be unique, in practice the first match is updated when there are several. [Bram Cohen, 2025-10-03](https://bramcohen.com/p/how-claude-web-is-broken)
- Known failure mode: when `old_str` matched nothing, Claude received a normal "OK" with no error, kept insisting its change worked, and its mental picture of the file drifted from the real file because it cannot reread the artifact. Cohen's proposed fix: return an explicit error and include the entire current artifact in that error so the model gets a fresh copy and retries. [Bram Cohen](https://bramcohen.com/p/how-claude-web-is-broken)
- The same bug was filed as an issue in October 2025 (a failed `old_str` created a new identical version and returned OK) and closed as resolved in December 2025. [claudeissues.com #9434](https://claudeissues.com/issue/9434-bug-claude-web-not-given-an-error-message-when-it-passes-in-an-incorrect-string)
- Anthropic's help center: "Ask Claude to change the artifact", or highlight text and click "Edit with Claude" so Claude edits the marked spot. A beta "inline edits" mode lets the user select the Claude icon, point at the part to change, and type the change. Claude "saves a new version" and the user can "Undo". [Claude Help Center](https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them)

**ChatGPT Canvas**
- OpenAI trained the model "to perform targeted edits when users explicitly select text through the interface, otherwise favoring rewrites." Users can highlight a section and ask for an edit or ask a question about it. [OpenAI, Introducing canvas](https://openai.com/index/introducing-canvas/) and [OpenAI Help Center](https://help.openai.com/en/articles/9930697-what-is-the-canvas-feature-in-chatgpt-and-how-do-i-use-it) (search summary)
- User-reported failure: an attempt to update one section ended with the whole document overwritten. [OpenAI community forum](https://community.openai.com/t/bug-in-canvas-keeps-trying-to-overwrite/1273448) (single user report, search summary)
- Status conflict: several 2026 community posts describe Canvas as retired and replaced by "Writing Blocks", while the help center still documents it. I found no official retirement announcement. [OpenAI community forum](https://community.openai.com/t/please-restore-canvas-as-a-persistent-workspace-writing-blocks-are-not-an-equivalent-replacement/1398999) (search summary)

**Gemini Canvas**
- Gemini Enterprise docs: the app "updates through search-and-replace edits without regenerating the entire file", and a select-and-ask option highlights a specific element within the app preview to focus the edit request on that component. [Google Cloud docs](https://docs.cloud.google.com/gemini/enterprise/docs/assistant-canvas) (search summary)
- Consumer Gemini: a "Select & ask" button in the Canvas panel, highlight a section, type the change. Direct text edits are also possible and are auto-saved. [Google Gemini Help](https://support.google.com/gemini/answer/16047321?hl=en) (search summary)

**v0 (Vercel)**
- v0 routes small edits (update text, fix syntax errors, reorder components) to a "Quick Edit" model tuned for speed, and sends new generations and large rewrites to the base model. [Vercel blog, 2025-06-01](https://vercel.com/blog/v0-composite-model-family)
- While output streams, v0 checks for errors and a custom AutoFix model (`vercel-autofixer-01`) fixes many mid-stream, then a final pass and a linter clean up. Reported error-free generation: v0-1.5-md 93.87 percent vs claude-4-opus 78.43 percent, claude-4-sonnet 64.71 percent, gemini-2.5-flash-preview 60.78 percent on Vercel's own eval. [Vercel blog](https://vercel.com/blog/v0-composite-model-family)

**Cursor (apply model)**
- Cursor has a frontier model sketch the change, then a fine-tuned "fast apply" model rewrites the entire file. Stated reasons: models struggle with diff formats, diffs make the model "think in fewer tokens", diffs are rarer in training data than whole files, and line numbers are unreliable. They tried Aider-style search/replace and found most models failed to produce accurate diffs at the time, with Claude Opus the exception. [Cursor blog, 2024](https://cursor.com/blog/instant-apply) (search summary of the post)
- Speculative edits made the full-file rewrite up to 9x faster, about 1,000 tokens per second on a fine-tuned Llama-3-70b hosted by Fireworks. The post is from 2024 and describes that era's system. [Cursor blog](https://cursor.com/blog/instant-apply)

**Hosted "apply" models (the Cursor idea as an API)**
- Morph v3 fast: $0.80 per 1M input, $1.20 per 1M output, about 10,500 tokens per second, vendor-claimed 96 to 98 percent merge accuracy (sources disagree on 96 vs 98). [OpenRouter](https://openrouter.ai/morph/morph-v3-fast), [Morph](https://www.morphllm.com/fast-apply-model) (search summary)
- Relace Apply 3: $0.85 per 1M input, $1.25 per 1M output, 256K context. Launch claim of more than 4,300 tokens per second. No independent accuracy figure found. [OpenRouter comparison](https://openrouter.ai/compare/morph/morph-v3-fast/relace/relace-apply-3) (search summary)
- OpenAI "Predicted Outputs" speeds up a full rewrite when most output is already known, but only on GPT-4o and GPT-4.1 series, rejected prediction tokens are billed as output, and it cannot be combined with tools. Not available for DeepSeek. [OpenAI docs](https://developers.openai.com/api/docs/guides/predicted-outputs) (search summary)

**Lovable (visual edits)**
- A custom Vite plugin gives each AI-generated JSX component a unique stable ID at compile time. The project code is synced into the browser as an AST (Babel, SWC). A click on a DOM element is traced to its JSX source location, edits mutate the AST client-side, and the preview updates optimistically with no model call for style and text changes. On save it emits clean JSX and pushes a diff. [Lovable blog, 2025-03-13](https://lovable.dev/blog/visual-edits)
- Lovable's docs now say a "preview toolbar" has replaced the earlier Visual edits experience, so the 2025 design may have changed. [Lovable docs](https://docs.lovable.dev/features/visual-edit) (search summary)

**bolt**
- I found no official bolt.new engineering source on its edit format. The open-source bolt.diy codebase includes a diff utility built on the `diff` library's `createTwoFilesPatch` and a `bolt_file_modifications` block with per-file diff entries. [bolt.diy source mirror](https://huggingface.co/spaces/T1ckbase/bolt.diy/blame/32ae66a8e599b1f9107fae85f2a87b92357cefd3/app/utils/diff.ts) (search summary, weak)

**DeepSite (closest analogue: DeepSeek editing one HTML file)**
- DeepSite is an open-source single-HTML-file generator on Hugging Face Spaces that uses DeepSeek V3 (model ID `deepseek-ai/DeepSeek-V3-0324` in the server code). Its prompt says "ALWAYS GIVE THE RESPONSE INTO A SINGLE HTML FILE". Follow-up edits use `<<<<<<< SEARCH`, `=======`, `>>>>>>> REPLACE` blocks, applied with the `diff-match-patch` library. [DeepSite server.js](https://huggingface.co/spaces/enzostvs/deepsite/blob/refs%2Fpr%2F87/server.js), [third-party write-up](https://starter-pack-blog.pages.dev/blog/deepsite-v2) (search summary)

**Aider (edit formats)**
- `whole`: the model returns a full copy of each changed file. "While simple, it can be slow and costly because the LLM has to return the entire file even if just a few lines are edited." [Aider edit formats](https://aider.chat/docs/more/edit-formats.html)
- `diff`: search/replace blocks in merge-conflict style. "This is an efficient format, because the model only needs to return parts of the file which have changes." `diff-fenced` exists because Gemini models "often fail to conform to the fencing approach". `udiff` was built for GPT-4 Turbo, which "tended to elide large sections of code". [Aider edit formats](https://aider.chat/docs/more/edit-formats.html)
- Architect mode: an architect model solves the task in plain text, a separate editor model turns that into file edits using `editor-diff` or `editor-whole`. [Aider edit formats](https://aider.chat/docs/more/edit-formats.html)
- Architect/editor results (2024-09-26): o1-preview as architect with DeepSeek as editor in `whole` format scored 85.0 percent, tied for best. o1-mini plus DeepSeek (whole) scored 71.4 percent vs 61.1 percent for o1-mini alone. The post calls DeepSeek "surprisingly effective" as an editor. [Aider architect post](https://aider.chat/2024/09/26/architect.html)
- Aider's four format principles: familiar (a format seen in training), simple (no JSON wrapping or escaping, "GPT is worse at editing code when it is structured as JSON or function calls"), high-level (ask for whole blocks such as full functions, disabling this raised errors 30 to 50 percent), flexible (apply imperfect edits leniently). Disabling flexible patching caused a 9x increase in editing errors. "GPT is terrible at working with source code line numbers." [Aider unified diffs](https://aider.chat/docs/unified-diffs.html)
- Aider troubleshooting: "Weaker models are more prone to disobeying the system prompt instructions." Remedies listed: use a stronger model (the page names DeepSeek V3 and R1 as acceptable), switch to `--edit-format whole`, try architect mode ("This two-step process often produces more reliable edits"), and reduce context ("Above about 25k tokens of context, most models start to become distracted"). [Aider edit errors](https://aider.chat/docs/troubleshooting/edit-errors.html)

**Aider polyglot leaderboard (225 Exercism exercises across 6 languages, page last updated 2025-11-20)** [Aider leaderboards](https://aider.chat/docs/leaderboards/)

| Model | Percent correct | Well-formed edits | Edit format | Cost of full run |
|---|---|---|---|---|
| DeepSeek-V3.2-Exp (Reasoner) | 74.2% | 97.3% | diff | $1.30 |
| DeepSeek R1 (0528) | 71.4% | 94.6% | diff | $4.80 |
| DeepSeek-V3.2-Exp (Chat) | 70.2% | 98.2% | diff | $0.88 |
| DeepSeek R1 + claude-3-5-sonnet (architect) | 64.0% | 100.0% | architect | $13.29 |
| DeepSeek R1 | 56.9% | 96.9% | diff | $5.42 |
| DeepSeek V3 (0324) | 55.1% | 99.6% | diff | $1.12 |
| DeepSeek Chat V3 (prev) | 48.4% | 98.7% | diff | $0.34 |
| DeepSeek Chat V2.5 | 17.8% | 92.9% | diff | $0.51 |
| Kimi K2 | 59.1% | 92.9% | diff | $1.24 |
| Qwen3 235B A22B (no think) | 59.6% | 92.9% | diff | not listed |
| Gemini 2.5 Flash 05-20 (no think) | 44.0% | 93.8% | diff | $1.14 |
| gpt-4.1-mini | 32.4% | 92.4% | diff | $1.99 |
| gpt-4.1-nano | 8.9% | 94.2% | whole | $0.43 |
| gpt-4o-mini | 3.6% | 100.0% | whole | $0.32 |
| gpt-5 (high), top row | 88.0% | 91.6% | diff | $29.08 |

**Other benchmarks**
- Diff-XYZ (JetBrains Research, NeurIPS 2025, 1,000 real edits): in v2 of the paper, search/replace "consistently performs best across all tasks for stronger models", and "for smaller open models, performance remains limited regardless of format." One reported contrast: GPT-4.1-mini scored 0.92 exact match on diff generation with search/replace and 0.01 with a verbose udiff variant. The v1 paper drew a different conclusion for small models (udiff variants best), so cite the version. [arXiv 2510.12487v2](https://arxiv.org/abs/2510.12487v2) (search summary)
- "To Diff or Not to Diff?" (ACL 2026 Findings): conventional diffs are hard for models because "fragile offsets and fragmented hunks make generation highly unnatural". Rewriting syntactically whole units (a function, a block) plus letting the model pick diff or full code per edit matched full-code accuracy while cutting latency and cost by over 30 percent on long files. [arXiv 2604.27296](https://arxiv.org/abs/2604.27296)
- Cline (2025-06-24): an "order-invariant multi-diff apply" algorithm (blocks still apply when the model returns them out of order) plus per-model marker styles raised diff edit success by over 10 percent on average, about 25 percent for Claude 3.5 Sonnet and 21 percent for GPT-4.1. [Cline blog](https://cline.bot/blog/improving-diff-edits-by-10)

### Inferences
- The well-formed-edit column is the number that matters here. DeepSeek's chat models produced valid search/replace blocks 98 to 99.6 percent of the time, better than gpt-5 (91.6 percent) and far better than what "weak model" folklore suggests. Search/replace is safe to use as the primary edit format with DeepSeek.
- Recommended edit format: Aider-style SEARCH/REPLACE blocks in plain text (not a JSON tool argument, per Aider's "simple" principle), each block covering a whole semantic unit (a full `<section>`, a full CSS rule, a full function), never line numbers, never unified diff.
- An HTML artifact is friendlier to search/replace than general code because sections can carry unique IDs, which makes the SEARCH text unique by construction. That removes the most common match failure (ambiguous or duplicated text).
- The architect/editor split is not needed at this size. It doubles calls and its benefit shows up with reasoning models that format badly, which is not DeepSeek's weakness.
- A hosted apply model (Morph, Relace) is a real option later for speed, but it adds a vendor and costs more per edit than a DeepSeek full rewrite (see A2 arithmetic). Not the simple path.

### Gaps
- The Aider leaderboard was last updated 2025-11-20. It has no rows for the DeepSeek V4 family that the DeepSeek API serves in December 2026, so the DeepSeek numbers are one generation old.
- I could not retrieve the current verbatim Claude artifact instructions on when to choose `update` vs `rewrite` (line or edit-count thresholds). Only third-party descriptions were found.
- No official bolt.new source on edit format. No source on how ChatGPT's internal canvas tool encodes edits.
- No benchmark found that directly compares whole-file vs search/replace on HTML specifically. All benchmarks are on general code.

---

## A2. For a 300 to 1,200 line HTML file, when is "rewrite the whole file" best, versus search/replace, and what fallbacks do robust systems use?

### Takeaway
At December 2026 DeepSeek prices a full rewrite of even a 1,200 line file costs about 1 to 2 cents, so money is not the deciding factor. The deciding factors are wait time and the risk of the model quietly dropping parts, which both grow with file length. Use search/replace by default, rewrite when the file is short or the change is broad, and always fall back from a failed patch to a rewrite.

### Cited Findings
- DeepSeek API prices on 2026-12-15: `deepseek-flash` (served by DeepSeek-V4.1-Flash) is $0.30 per 1M input (cache miss), $0.006 per 1M input (cache hit), $1.20 per 1M output at peak. `deepseek-v4-pro` is $1.32 input (miss), $0.044 (hit), $3.96 output at peak. Off-peak is half price. Peak is 01:00 to 04:00 and 06:00 to 10:00 UTC on weekdays, everything else is off-peak. Both list 1M context and 384K max output. [DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing)
- Whole-file output "can be slow and costly because the LLM has to return the entire file even if just a few lines are edited." [Aider edit formats](https://aider.chat/docs/more/edit-formats.html)
- Silent dropping is a documented whole-file and lazy-model failure: GPT-4 Turbo "tended to elide large sections of code" and wrote lazy placeholder comments on 12 of the benchmark tasks with search/replace, 4 with unified diffs. [Aider unified diffs](https://aider.chat/docs/unified-diffs.html)
- Failure-to-match is the documented patch failure. Aider's answer is layered leniency (normalize hunks, match on relative indentation, split big hunks into sub-hunks, vary the context, get progressively more permissive), worth a 9x reduction in edit errors. [Aider unified diffs](https://aider.chat/docs/unified-diffs.html)
- Aider's documented fallback when edits keep failing: switch to the `whole` format. [Aider edit errors](https://aider.chat/docs/troubleshooting/edit-errors.html)
- Claude's lesson: a failed match must return an explicit error and a fresh copy of the file, otherwise the model keeps "fixing" a file it no longer sees correctly. [Bram Cohen](https://bramcohen.com/p/how-claude-web-is-broken)
- v0's pattern: small edits to a fast edit model, large changes to full generation, then an automatic fix pass. [Vercel blog](https://vercel.com/blog/v0-composite-model-family)
- Cursor's pattern: always a full-file rewrite, made fast by a custom model. [Cursor blog](https://cursor.com/blog/instant-apply)
- DeepSite applies DeepSeek's search/replace blocks with `diff-match-patch` (a fuzzy matching library). [DeepSite server.js](https://huggingface.co/spaces/enzostvs/deepsite/blob/refs%2Fpr%2F87/server.js) (search summary)
- One 2026 tutorial estimates a full rewrite of a 400 line file at 4,000 to 6,000 output tokens vs 200 to 500 for a local diff, and warns of a 20 to 30 percent chance a naive patch fails to apply cleanly. Unverified tutorial figures. [tech-insider.org](https://tech-insider.org/build-fast-apply-patch-engine-diff-vs-rewrite-2026/) (search summary)
- The adaptive approach (let the model choose diff or full code per edit) matched full-code accuracy with over 30 percent lower latency and cost. [arXiv 2604.27296](https://arxiv.org/abs/2604.27296)

### Inferences

**Cost arithmetic (my estimate, assuming about 12 tokens per line of HTML/CSS/JS and a 1,000 token instruction prompt, `deepseek-flash` peak prices)**

| Case | Input tokens | Output tokens | Cost at peak | Cost off-peak |
|---|---|---|---|---|
| 300 line file, full rewrite | 4,600 | 3,600 | about $0.006 | about $0.003 |
| 1,200 line file, full rewrite | 15,400 | 14,400 | about $0.022 | about $0.011 |
| 1,200 line file, search/replace edit | 15,400 | about 400 | about $0.005 | about $0.003 |
| Same edit with the file already in the prompt cache | 15,400 (hit) | about 400 | about $0.0006 | about $0.0003 |
| 1,200 line file, full rewrite on `deepseek-v4-pro` | 15,400 | 14,400 | about $0.077 | about $0.039 |
| 1,200 line file merged by Morph v3 fast (for comparison) | about 14,900 | 14,400 | about $0.029 | n/a |

- 1,000 full rewrites of the largest file cost about $22 at peak on the cheap model. US business hours (14:00 to 22:00 UTC) fall entirely in DeepSeek's off-peak window, so US daytime use is half price.
- Wait time is the real cost. Output speed for `deepseek-flash` was not found, so as a planning formula: seconds = output tokens / tokens per second. At an assumed 60 to 150 tokens per second, a 300 line rewrite takes roughly 25 to 60 seconds and a 1,200 line rewrite roughly 95 to 240 seconds. A search/replace edit of 400 tokens finishes in a few seconds. This gap, not the price, is why patching matters on bigger files.
- Rewrite is simply the best choice when: the file is under roughly 300 to 400 lines, the request is a restyle or restructure that touches most of the file, the request is vague ("make it better"), or a patch just failed. Search/replace is best when the file is over roughly 400 lines and the change is local (a number, a paragraph, one section, a color).
- Recommended fallback ladder (simplest reliable version):
  1. Ask for SEARCH/REPLACE blocks. Apply with exact match and require exactly one match per block.
  2. If a block does not match, retry the match with whitespace-insensitive comparison, then a fuzzy match with a high threshold (the `diff-match-patch` library does this and is what DeepSite uses).
  3. If it still fails, send one retry to the model with an explicit error naming the failed block plus the current file (Cohen's fix).
  4. If that fails, ask for a full rewrite.
  5. After any edit, run cheap deterministic checks before saving the version: the HTML parses, every section ID that existed before still exists unless the user asked to remove it, the output is not drastically shorter than the input, and no placeholder text such as "rest of code unchanged" appears. On failure, discard and fall back or tell the user.
- Step 5 is the guard against the "silently dropped parts" risk of full rewrites. A structural check on section IDs is a format check on a structured artifact, not a judgment about meaning.
- Apply the blocks all-or-nothing and in an order-invariant way (Cline's finding), so a half-applied edit never becomes a saved version.

### Gaps
- No measured output speed for `deepseek-flash` or `deepseek-v4-pro` was found. The latency ranges above rest on an assumed speed.
- No published measurement of how often DeepSeek drops content in a long HTML rewrite. The risk is inferred from GPT-4 Turbo laziness data and general experience.
- The 12 tokens per line figure is an assumption. Dense inline SVG or minified script would push it higher.
- Whether `deepseek-flash` caches the artifact prefix reliably between turns (to get the $0.006 rate) was not tested, since no paid calls were made.

---

## A3. Versioning: how do products store versions, show history, restore, and branch? What is the minimal data model?

### Takeaway
Products keep an ordered list of immutable versions per artifact, each created by one model turn or one inline edit, with simple previous/next arrows and a restore action. True branching is rare. Claude tells users to ask for a new artifact when they want a different direction.

### Cited Findings
- Claude: an inline edit "saves a new version" and offers "Undo". To try another direction while keeping current work, the user is told to "send a new message and ask for a new artifact." "Editing an earlier message can replace it and everything after it", and later messages may not be recoverable. [Claude Help Center](https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them)
- Claude: every `update` produced a new version, even when the update failed to match (the bug created an identical new version). [claudeissues.com #9434](https://claudeissues.com/issue/9434-bug-claude-web-not-given-an-error-message-when-it-passes-in-an-incorrect-string)
- Claude: a published artifact can be built on by copying it into a new chat. "Your version is separate, so nothing you do affects the original." [Claude Help Center](https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them)
- ChatGPT Canvas: the user can "restore previous versions of your work by using the back button in canvas", version arrows in the top toolbar step through and restore versions, and a "show changes" view exists. Canvas launched without a change view and added tracked changes later. [OpenAI Help Center](https://help.openai.com/en/articles/9930697-what-is-the-canvas-feature-in-chatgpt-and-how-do-i-use-it), [VentureBeat](https://venturebeat.com/ai/chatgpts-canvas-now-shows-tracked-changes) (search summaries)
- A 2026 community complaint says canvas version history was "removed without notice", which shows users notice and miss it. [OpenAI community forum](https://community.openai.com/t/feature-request-bring-back-full-chat-version-history-and-message-recovery/1404627) (search summary, user report)
- Lovable saves by computing a diff and pushing only changed lines to the project's cloud environment. [Lovable blog](https://lovable.dev/blog/visual-edits)

### Inferences
- Minimal data model that covers history, restore, and a future branch feature:
  - `artifact`: id, owner, project, title, kind, `current_version_id`, created_at.
  - `artifact_version`: id, artifact_id, `parent_version_id` (nullable), full `source` text, `prompt` (the user message that produced it), `edit_kind` (create, patch, rewrite, manual text edit, data refresh, restore), model name, created_by, created_at. Optionally the applied search/replace blocks for a "what changed" view.
- Store the full source on every version, not diffs. A 1,200 line file is on the order of 50 to 60 KB, so 50 versions is a few MB. Full copies make restore a pointer move and remove any patch-replay failure.
- "Restore" should create a new version whose parent is the old one (never delete forward history). That gives linear history today, and `parent_version_id` already encodes a tree if branching is wanted later.
- Do not create a version when a patch fails or changes nothing (Claude's bug).
- "Show changes" can be computed on demand from two stored sources with the `diff` library. No need to store it.

### Gaps
- No primary source found on how v0, bolt, or Lovable store and present version history (v0 forks, Lovable revert, bolt checkpoints). Not researched in depth.
- No source describes the storage schema of any product. The data model above is my design, not an observed one.

---

## A4. Point-and-tweak: how does "click an element, then describe the change" work in a sandboxed iframe, and is it worth it early?

### Takeaway
The pattern is: a small script inside the iframe highlights the element under the pointer, and on click posts an identifier (a stable ID or selector) plus a short HTML or text snippet to the host page, which attaches it to the next chat message. The hard part is stable identity, which is nearly free if the artifact template gives every section an ID from day one. A basic section-level picker is cheap. A Lovable-style visual editor is not.

### Cited Findings
- Lovable assigns each generated component a stable unique ID at build time, then maps a click on a DOM element back to its source location through those IDs. It argues regex-style replacement "fails with nested components, complex JSX, or when components use dynamic expressions." It needs a Vite plugin, a persistent dev server, and in-browser AST tooling. [Lovable blog](https://lovable.dev/blog/visual-edits)
- Gemini Canvas has a select-and-ask option that highlights a specific element in the app preview to focus the edit request on that component. [Google Cloud docs](https://docs.cloud.google.com/gemini/enterprise/docs/assistant-canvas) (search summary)
- Claude's beta inline edits: select the Claude icon, "point at the part you want changed, and type the change." Bigger jobs continue in chat. [Claude Help Center](https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them)
- ChatGPT Canvas: highlight a portion and ask for an edit or a question about it. The model was trained to make targeted edits when the user has selected text. [OpenAI](https://openai.com/index/introducing-canvas/)
- A feature request for a similar preview panel specifies the design plainly: clicking an element injects its selector, tag, text, and source location into the chat session, using an iframe with `postMessage`. [slopus/happy issue 802](https://github.com/slopus/happy/issues/802) (search summary)
- OpenEyes, an open-source browser extension, lets the user pick an element and sends its HTML plus a cropped screenshot to a coding session. [gaardhus/OpenEyes](https://github.com/gaardhus/OpenEyes) (search summary)
- The parent page cannot read into a sandboxed cross-origin iframe, so anything the host learns must be posted out by a script running inside the iframe. [joshua.hu on sandboxed iframes](https://joshua.hu/rendering-sandboxing-arbitrary-html-content-iframe-interacting) (search summary)

### Inferences
- Simplest workable design: the host injects a tiny picker script into the artifact HTML at render time (not stored in the artifact source). In "pick" mode it outlines the nearest ancestor that has an `id` or a `data-section` attribute, and on click posts `{ sectionId, tag, text snippet (first ~200 chars), outerHTML length }` to the parent. The host shows a chip ("Editing: Revenue chart") and adds "The user is pointing at the element with id X" plus that element's current source to the model prompt.
- This also improves patch reliability: the model is handed the exact block to search for, so the SEARCH text matches.
- Worth it early only at section granularity, and only because it falls out of the template rule "every section has a stable id". The cost is roughly one small injected script and one message handler. Element-level picking with CSS selector generation, and direct style editing without the model, are later features.
- Security note: validate `event.source` is the artifact iframe and treat the posted text as untrusted content, since the artifact is model-written code.

### Gaps
- No engineering write-up found for how Claude, ChatGPT, or Gemini implement their pickers internally (what is posted, how elements are identified).
- Onlook, stagewise, and react-grab were not confirmed. Search returned nothing usable on them.
- No usage data found on how often users actually use point-to-edit vs typing, so "worth it" is a judgment.

---

## A5. Separating content/data from presentation so that data or text tweaks need no model, and "regenerate with latest data" is free

### Takeaway
Little is published on this as a product pattern, but the pieces exist: Lovable makes text and style edits with no model call, Claude artifacts keep stored data apart from the page, and slide tools mark special content with data attributes. The practical version for a single-file artifact is a JSON data block in the page that the host can replace, plus marked editable text regions.

### Cited Findings
- Lovable's visual edits make "precise, targeted changes without requiring AI intervention", applied client-side and previewed instantly, because regenerating through the model "costs time and compute". [Lovable blog](https://lovable.dev/blog/visual-edits)
- Gemini Canvas allows direct text edits in the canvas, auto-saved, with no prompt. [Google Gemini Help](https://support.google.com/gemini/answer/16047321?hl=en) (search summary)
- Claude template artifacts let the user "type in a doc, edit a slide, or move elements on a design canvas" directly. [Claude Help Center](https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them)
- Claude artifacts keep data between sessions in storage that is separate from the page code (personal or shared, defaults of 100 MB and 25,000 documents for new artifacts). [Claude Help Center](https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them)
- dom-to-pptx reads speaker notes from a `data-pptx-notes` attribute on the slide element, an example of content carried in data attributes for a later converter. [dom-to-pptx](https://github.com/atharva9167j/dom-to-pptx)
- Anthropic's pptx skill keeps charts native by passing data to `addChart()` rather than drawing them, and uses images only for chart types PowerPoint cannot draw. [anthropics/skills pptx SKILL.md](https://github.com/anthropics/skills/blob/main/skills/pptx/SKILL.md)

### Inferences
- Recommended template contract (cheap to require on day one):
  - One `<script type="application/json" id="artifact-data">` block holding every number, label, list, and chart series the page shows. Page script reads it and renders. The model is told never to hard-code those values in markup.
  - Text meant for humans to tweak sits in elements marked `data-editable` with stable IDs.
  - Each top-level block is a `<section id="..." data-section="...">`.
- What this buys:
  - "Refresh with latest project data": the host rebuilds the JSON from the database and swaps the block. No model call, no cost, new version saved with `edit_kind = data refresh`.
  - Inline text edit: the host toggles `contenteditable` on `data-editable` elements via the injected script, receives the new text by `postMessage`, and writes it back into the stored source by ID. No model call.
  - Exports (B sections) can read the same JSON for native charts.
- The data block must record where each value came from (a query name or entity ID) or the host cannot rebuild it. That means the generating step should receive data from the host as a named JSON payload and be told to reference it, rather than inventing its own shape. This is the one real design cost.
- Failure mode to plan for: the model ignores the contract and hard-codes numbers. Detect with a deterministic check (data block exists and parses, charts reference it) and regenerate.

### Gaps
- No published description found of any chat product that binds an artifact to live host data with a replaceable JSON block. This section is mostly design inference.
- No data on how reliably a cheap model follows a "data in JSON, never in markup" rule across 300 to 1,200 line outputs.

---

## A6. How does the model "see" the artifact when discussing it, and what does that cost on a text-only cheap model?

### Takeaway
For a text-only cheap model the answer is to pass the current source every turn. It is the ground truth, it is what the patch must match, and with prompt caching it costs almost nothing. Screenshots are a quality-check tool used by vision-capable systems, not a requirement for editing.

### Cited Findings
- Claude does not reread the artifact after editing, so its view can drift from the real file, which caused repeated failed edits. The proposed fix is to hand the model the entire current artifact. [Bram Cohen](https://bramcohen.com/p/how-claude-web-is-broken)
- Aider: "Above about 25k tokens of context, most models start to become distracted." [Aider edit errors](https://aider.chat/docs/troubleshooting/edit-errors.html)
- Anthropic's pptx skill gives the model a rendered view for visual checking: convert the deck to PDF with LibreOffice, then to JPEGs with `pdftoppm -jpeg -r 150`, and inspect the images. It also has a text extraction script (`slide_text.py`) that returns text, tables, chart data, and notes as an outline. [anthropics/skills pptx SKILL.md](https://github.com/anthropics/skills/blob/main/skills/pptx/SKILL.md)
- OpenEyes sends the picked element's HTML together with a cropped screenshot. [gaardhus/OpenEyes](https://github.com/gaardhus/OpenEyes) (search summary)
- DeepSeek input pricing: $0.30 per 1M tokens uncached and $0.006 per 1M cached at peak on `deepseek-flash`. [DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing)

### Inferences
- A 1,200 line artifact is about 14,000 to 15,000 tokens, under Aider's 25k "distraction" line. Sending the full source each turn costs about $0.0045 uncached and under $0.0001 cached per turn on `deepseek-flash`. There is no reason to summarize or outline at this size.
- Always send the current stored version, never rely on the copy earlier in the conversation, and drop older copies from history so only one version of the file is in context. This is the direct lesson from Claude's drift bug and keeps tokens flat.
- A text outline (section IDs, headings, data keys) is useful as a cheap extra for pure "talk about it" questions and for choosing between patch and rewrite, but it does not replace the source for edits.
- Screenshots: only useful with a vision model, and only for "does it look right" checks. If wanted later, the same headless browser used for PDF export (B1) can produce the screenshot, and a vision-capable model can be called only for a "check my design" action. Not needed for the first version.

### Gaps
- Not verified whether the December 2026 DeepSeek models accept image input. The pricing page lists text token prices only.
- No measured comparison of edit quality with source only vs source plus screenshot.
- No public detail on what Claude, ChatGPT, or Gemini place in context for an existing artifact (full source each turn vs incremental).

---

## A7. Runtime error loop: capturing console errors from the sandboxed iframe and offering a one-click fix

### Takeaway
This is a standard, small feature: a script inside the iframe catches errors and posts them to the host, which shows a "fix this" button that sends the error text and the current source to the model. Claude ships exactly this as "Try fixing with Claude".

### Cited Findings
- Claude: clicking "Try fixing with Claude" near an error copies the error details into a new message. "Claude will attempt to fix the error, but success isn't guaranteed." [Claude Help Center](https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them)
- v0 goes further and fixes errors automatically during and after streaming with a dedicated AutoFix model plus a linter, which is a large part of its reported 93.87 percent error-free rate. [Vercel blog](https://vercel.com/blog/v0-composite-model-family)
- Browsers do not expose an iframe's console to its parent. Capture has to happen inside the iframe and be relayed with `window.parent.postMessage` carrying message, source, line, column, and error fields. [Stack Overflow mirror](https://kiwix.lema.org/stackoverflow.com_en_all_2023-11/questions/33211340/return-console-log-info-from-iframe-in-javascript) (search summary)
- An npm package, `iframe-console`, gathers iframe errors and console messages and forwards them to a target window. [npm iframe-console](https://www.npmjs.com/package/iframe-console) (search summary, maintenance not checked)

### Inferences
- Implementation: inject a short script as the first element of `<head>` at render time that registers `window.onerror`, an `unhandledrejection` listener, and a wrapper on `console.error`, then posts `{ type: 'artifact-error', message, line, col, stack }` to the parent. Keep the first few errors, dedupe, and cap length.
- Host side: show a small banner on the artifact ("This page hit an error. Fix it"). One click sends the error, the line number, and about 10 lines of source around that line as a normal edit request. This fits the same patch-then-rewrite ladder as A2.
- Two cheap additions worth having: a "blank page" detector (the script reports whether `document.body` has visible content a moment after load), and a hard cap of one automatic fix attempt so a broken artifact cannot loop and burn tokens.
- Because the injected script is added by the host and not stored in the source, it can be upgraded for all artifacts at once and it is absent from exported files.

### Gaps
- No public write-up of Claude's or v0's exact in-iframe error capture code.
- No data on fix success rates for a cheap model on runtime errors in generated HTML.

---

## B1. HTML to PDF: which technique, at what cost, and what CSS should the template include up front?

### Takeaway
Browser print with a print stylesheet is free, gives real selectable text, and is the right first step. When a one-click "Download PDF" is needed, run headless Chromium with Playwright on the existing Railway worker rather than on Vercel. Client-side image-based libraries (html2pdf.js) produce blurry, unselectable output and should be avoided.

### Cited Findings

**Headless Chromium on Vercel**
- Vercel's guide (last updated 2026-08-24): use `puppeteer-core` with `@sparticuz/chromium`, because plain `puppeteer` downloads a Chrome build of about 280 MB. Standard functions have a 250 MB uncompressed limit. "Large functions" (beta) allow up to 5 GB on Node.js and require Fluid compute. `@sparticuz/chromium` recommends 1,600 MB of memory or more. Default function memory is 2 GB, max 2 GB on Hobby and 4 GB on Pro. Max duration is 300 s default, 800 s max on Pro. [Vercel guide](https://vercel.com/kb/guide/deploying-puppeteer-with-nextjs-on-vercel)
- With `@sparticuz/chromium-min` the function downloads the Chromium archive at startup, so the first request to a new instance is slower. [Vercel guide](https://vercel.com/kb/guide/deploying-puppeteer-with-nextjs-on-vercel)
- Community reports of bundle-size trouble (57 MB against an older 50 MB compressed cap) and of cold-start delays over 20 seconds on other serverless platforms. [Vercel community](https://community.vercel.com/t/sparticuz-chromium-min-working-with-vercel-for-pdf/7877), [DEV post](https://dev.to/ironsoftware/puppeteer-cold-start-timeout-on-serverless-lambda-azure-functions-fixed-2lec) (search summaries, the 20 s figure is not Vercel-specific)

**Headless Chromium on Railway**
- Railway has an official Playwright guide. A plain Node image fails with missing library errors, so a Dockerfile that installs browser dependencies is required. Railway recommends at least 1 GB of memory for the service, more for concurrent pages. [Railway docs](https://docs.railway.com/guides/playwright) (search summary)
- Railway's Browserless templates plan on roughly 200 to 500 MB of RAM per concurrent browser session and set limits such as 5 concurrent, 10 queued, 60 s timeout. [Railway Browserless template](https://railway.com/deploy/browserless-2) (search summary)

**Hosted render APIs (prices read 2026-12-15)**
- Cloudflare Browser Rendering: free plan 10 browser minutes per day and 3 concurrent browsers. Paid Workers plan includes 10 browser hours per month, then $0.09 per browser hour, 10 concurrent browsers included, $2.00 per extra. [Cloudflare pricing](https://developers.cloudflare.com/browser-rendering/pricing/)
- Cloudflare has a `/pdf` REST endpoint that accepts either a `url` or a raw `html` string, with `pdfOptions` (format, landscape, printBackground, preferCSSPageSize, scale, margins, header and footer templates) and `addStyleTag`. It needs only an API token, no Worker. Request bodies up to 50 MB. [Cloudflare /pdf endpoint](https://developers.cloudflare.com/browser-rendering/rest-api/pdf-endpoint/)
- Browserless: free 1,000 units per month (a unit is up to 30 seconds of browser time), Prototyping $25 per month for 20,000 units, Starter $140 for 180,000, Scale $350 for 500,000 (annual billing prices), overage about $0.0015 to $0.0020 per unit. [Browserless pricing](https://www.browserless.io/pricing)
- PDFShift: free 50 credits per month (15 MB file cap, 30 s timeout), Starter $9 for 500, Boost $24 for 2,500, Growth $39 for 5,000, Business $99 for 25,000. [PDFShift pricing](https://pdfshift.io/pricing)
- DocRaptor: free for 5 documents per month, then from $15 per month. It uses the Prince engine, which produced the smallest file and redrew charts as vectors in one test, but did not run the page's modern JavaScript, so totals and charts were missing until the page was rewritten in ES5. [HackerNoon benchmark, 2026-10-20](https://hackernoon.com/benchmarking-12-html-to-pdf-apis-across-14-rendering-checks) (author is the founder of PDFGate, one of the tested APIs)
- Gotenberg: MIT license, 13.8k stars, a Docker image (`gotenberg/gotenberg:9`) that wraps headless Chromium for HTML to PDF and LibreOffice for office formats behind an HTTP API. Self-hosted, no per-document fee. [Gotenberg GitHub](https://github.com/gotenberg/gotenberg)
- Same benchmark: Chromium-based APIs ran page JavaScript unmodified and averaged about 1.5 to 3.7 seconds for a 4 page invoice. [HackerNoon benchmark](https://hackernoon.com/benchmarking-12-html-to-pdf-apis-across-14-rendering-checks)

**Client-side libraries**
- html2pdf.js (MIT, 4.9k stars, 475 open issues, README copyright 2017 to 2019): it renders the content to an image with html2canvas and puts that image in a PDF with jsPDF. README-stated limits: text is not selectable or searchable, files can be large, html2canvas "doesn't render everything perfectly", the root element is resized so content can reflow, and content beyond canvas size limits can produce a blank PDF. [html2pdf.js GitHub](https://github.com/eKoopmans/html2pdf.js)
- Blurry output comes from the default html2canvas scale of 1. Raising it improves sharpness but never makes text selectable. [Nutrient blog](https://www.nutrient.io/blog/how-to-convert-html-to-pdf-using-html2pdf/) (search summary)
- Paged.js (MIT, 1.6k stars): a polyfill for CSS Paged Media that paginates content in the browser, after which the browser prints to PDF. Its CLI uses Puppeteer. [Paged.js GitHub](https://github.com/pagedjs/pagedjs)
- Paged.js moves elements during pagination, and "detaching a canvas element from DOM clears its content", so canvas charts can come out blank. [XWiki issue XWIKI-19568](https://jira.xwiki.org/browse/XWIKI-19568) (search summary)

**Canvas charts and print**
- Chart.js docs: hook `onbeforeprint` and manually resize each chart, because "Chart.js is unable to properly resize for the print layout" on its own. Sizing a canvas with CSS alone makes it blurry. A higher device pixel ratio helps when printing at higher DPI. [Chart.js responsive docs](https://github.com/chartjs/Chart.js/blob/master/docs/configuration/responsive.md) (search summary)
- In Chromium-made PDFs, canvas charts are stored as images and look soft when zoomed or printed. The benchmark author suggests drawing the canvas at 2 to 3 times size or using SVG. [HackerNoon benchmark](https://hackernoon.com/benchmarking-12-html-to-pdf-apis-across-14-rendering-checks)
- reveal.js handles print with a dedicated print stylesheet switched on by a `?print-pdf` URL flag, then the normal browser print dialog (landscape, no margins, background graphics on). Confirmed to work only in Chrome and Chromium. [reveal.js PDF export](https://revealjs.com/pdf-export/)

### Inferences

**Comparison**

| Option | Cost | Quality | Main failure modes | Fit |
|---|---|---|---|---|
| Browser print with print stylesheet | Free | Real text, vector SVG, exact fonts | User must click through the print dialog, results differ by browser, backgrounds off by default | Ship first |
| Playwright on the Railway worker | Worker RAM (about 0.3 to 0.5 GB per render in flight) | Same as Chrome, fully controlled | Memory spikes with concurrency, needs a Dockerfile with browser libraries, queue needed | Best one-click option for this stack |
| Chromium inside a Vercel function | Function time at 2 GB or more | Same as Chrome | Bundle size limit, slow cold start, version pinning between `puppeteer-core` and `@sparticuz/chromium` | Works, more fragile, no reason to choose it when a worker exists |
| Cloudflare `/pdf` REST | $5 Workers plan, then $0.09 per browser hour (a 5 second render is about $0.000125) | Same as Chrome | Third party receives the HTML, bot-flagged outbound requests, account dependency | Cheapest no-ops alternative |
| Browserless, PDFShift | About $9 to $25 per month entry | Chrome quality | Monthly fee, third party receives content | Only if no one wants to run a browser |
| DocRaptor (Prince) | From $15 per month | Best print typography | Does not run modern JavaScript, so script-rendered artifacts break | Poor fit for interactive artifacts |
| Gotenberg self-hosted | One more Railway service | Chrome quality, plus LibreOffice | Another service to run | Good if office conversion is also wanted |
| html2pdf.js, jsPDF plus html2canvas | Free | Blurry image, no selectable text, cut-off content | All of the README limits | Avoid |
| Paged.js | Free | Good pagination | Blank canvases, heavy, slow on long pages | Only for book-like documents |

- Recommendation: step 1, a "Print / Save as PDF" button that calls `window.print()` inside the artifact frame, relying on a print stylesheet baked into the template. Step 2, when a real download or emailing a PDF is needed, a worker job that opens the stored artifact HTML in Playwright with `page.setContent`, waits for a ready signal, and calls `page.pdf({ printBackground: true, preferCSSPageSize: true })`. One browser instance kept warm in the worker, one page per job, a small concurrency cap.
- The artifact is untrusted model-written code. Render it in the worker with network access blocked (or allow-listed) and no credentials, and never on a host that holds secrets in the environment the page could reach.
- Print CSS to put in the artifact template from day one (standard CSS, not from a fetched source):
  - `@page { size: letter; margin: 0.5in; }` (or A4).
  - `@media print` rules that hide controls (`.no-print { display: none }`), remove fixed and sticky positioning, drop shadows and animations, and set `-webkit-print-color-adjust: exact; print-color-adjust: exact;` so backgrounds print.
  - `section { break-inside: avoid; }` plus `h2, h3 { break-after: avoid; }` and `table, figure, .chart { break-inside: avoid; }`.
  - Collapsed or tabbed content must be fully expanded in print: `details` open, all tab panels visible, carousels stacked.
  - Charts in a container with a fixed aspect ratio and `max-width: 100%`.
- Chart handling: prefer SVG charts in the template, since SVG prints as crisp vectors with no extra work. If canvas charts are allowed, the template should include a `beforeprint` handler that replaces each canvas with an `<img>` made by `toDataURL()` at 2 to 3 times resolution, and an `afterprint` handler that restores it. For the server render, call the same function before `page.pdf()`.
- Interactive state: decide a rule and encode it in the template, for example "print shows the default state of filters, and every tab or accordion expanded". A `window.__artifactReady` flag that the page sets when charts finish drawing gives the worker a reliable wait condition.

### Gaps
- The DocRaptor pricing page returned 404, so its price comes from the third-party benchmark only.
- No Vercel-specific cold-start measurement for Chromium in 2026 was found.
- Railway's per-GB memory price was not looked up, so the worker render cost is given as RAM, not dollars.
- No fetched source for the specific print CSS list. It is standard CSS from general knowledge and should be verified in a quick test across Chrome and Safari.
- html2pdf.js release recency is unclear: the repo page showed no release date, while a CDN listing shows a 0.14.0 version. Paged.js last-commit date also not shown. Treat both as slow-moving.

---

## B2. HTML slideshow: options for a web-native deck, and should the model write a neutral outline rendered by a trusted template?

### Takeaway
For a model-driven product the reliable route is to have the model produce a slide outline (structured JSON or Markdown) and render it with a deck template the team controls. Freeform slide HTML is where the overflow, alignment, and export problems come from, and the vendors who started there have been moving away from it.

### Cited Findings
- reveal.js: PDF export through its print stylesheet (`?print-pdf`), Chrome and Chromium only. Slides too tall for a page spill onto more pages unless `pdfMaxPagesPerSlide` is set. Speaker notes can print as an overlay or on a separate page. `decktape` is the command-line alternative. [reveal.js PDF export](https://revealjs.com/pdf-export/)
- Marp CLI (MIT): Markdown in, HTML, PDF, PPTX, and PNG or JPEG out. Conversion needs Chrome, Edge, or Firefox installed. Presenter notes supported in regular PPTX and as PDF annotations. `--images png` writes one image per slide. [Marp CLI README](https://github.com/marp-team/marp-cli/blob/main/README.md)
- Slidev: Markdown plus Vue components. Export is Playwright-based and writes PDF by default. "All the slides in the PPTX file will be exported as images, so the text will not be selectable." Presenter notes carry over per slide. [Slidev exporting guide](https://sli.dev/guide/exporting) (search summary)
- reveal.js and Slidev are both listed as MIT licensed in a secondary comparison. [open-design.ai blog](https://open-design.ai/blog/slidev/) (search summary, not verified against the LICENSE files)
- Presenton (open source) separates content from layout: slide templates are HTML and Tailwind CSS designs, and its API accepts user-supplied slide outlines in a `slides_markdown` field. [Presenton README](https://github.com/presenton/presenton)
- Kimi Slides: a reviewer advises trimming the outline before rendering because the model gives every section an equal slide count, which implies an outline step before slide rendering. [layer3labs guide](https://www.layer3labs.io/guides/kimi-k3-for-presentations) (search summary)
- Z.ai's slide agent returns slides as HTML pages through its API and offers PDF export only. Its docs list PPTX as "coming soon". [Z.ai docs](https://docs.z.ai/guides/agents/slide), [BigModel docs](https://docs.bigmodel.cn/cn/guide/agents/glm-ppt) (search summary, page date unknown)
- Genspark generates HTML that is then converted into a slideshow, and its changelog lists repeated PPTX export fixes for fonts, images, and layer ordering. [Genspark changelog](https://www.genspark.ai/docs/ai_slides_changelog) (search summary)
- Manus: "Previously, Manus generated slides in a web format and converted them to .pptx on export, which could cause formatting issues." It moved to generating native .pptx. [Manus blog](https://manus.im/blog/manus-ppt-slides) (search summary)
- Anthropic's current pptx skill does not use HTML at all for new decks. The model writes a PptxGenJS script against a fixed 10 by 5.625 inch canvas. [anthropics/skills pptx SKILL.md](https://github.com/anthropics/skills/blob/main/skills/pptx/SKILL.md)

### Inferences
- The model should write a neutral outline, not slide HTML. Reasons: (1) a slide is a fixed-size box and models are poor at knowing when text overflows it, while a template can enforce limits such as a maximum bullet count and auto-shrink; (2) the same outline can feed the HTML deck, the PPTX, and the PDF; (3) the outline is small (a 12 slide deck is roughly 1,000 to 2,000 tokens), so a cheap model does it fast and for a fraction of a cent; (4) Manus and Genspark both show the pain of converting freeform web slides after the fact.
- Suggested outline shape per slide: `layout` (title, bullets, big number, chart, two column, quote, image plus text), `title`, `bullets[]`, `stat { value, label }`, `chart { type, series, categories }` or a reference to a key in the artifact's JSON data block, `notes`.
- Re-flowing a long artifact into slides is then a summarize-and-select task: give the model the artifact's section list and data block, ask for at most N slides using only the allowed layouts, one idea per slide, numbers copied from the data block by key rather than retyped.
- Renderer choice for the web deck: plain CSS scroll-snap sections (each slide a `100vh` section with `scroll-snap-align: start`, arrow-key handler, about 50 lines of code, zero dependencies) is enough for viewing and prints to PDF with `break-after: page` per slide. reveal.js is the upgrade when speaker view, fragments, and overview mode are wanted. Marp and Slidev are authoring tools for humans writing Markdown and add a build step that a chat product does not need.
- Setting the slide box to a fixed 16:9 design size (for example 1280 by 720 CSS pixels, scaled with a transform) keeps the HTML deck, the PDF, and screenshot export all pixel-consistent.

### Gaps
- impress.js was not researched. No current maintenance data found.
- reveal.js, Slidev licenses and release recency were not verified from their repositories.
- No quantitative comparison found of outline-then-template vs freeform slide HTML quality. The conclusion rests on vendor behavior and reasoning.
- Could not confirm how Gamma or Beautiful.ai represent slides internally.

---

## B3. PowerPoint: which approaches produce genuinely editable slides and native charts, and how do the AI slide products do it?

### Takeaway
PptxGenJS driven by a structured outline is the simplest way to get truly editable text and native PowerPoint charts from a Node stack. Converters that start from finished HTML (dom-to-pptx, Marp editable mode, LibreOffice) give editable text boxes at best and lose charts, layout structure, or fidelity. Screenshot-per-slide is pixel perfect and not editable.

### Cited Findings

**Libraries**
- PptxGenJS: MIT license, 6.5k stars, 3,463 commits, 240 open issues and 84 open pull requests, runs in Node and in browsers, supports charts, tables, images (including SVG), custom slide masters, and `tableToSlides()` to turn an HTML table into slides. Copyright notice dated 2026. [PptxGenJS GitHub](https://github.com/gitbrent/PptxGenJS)
- PptxGenJS gotchas documented in Anthropic's skill: default canvas `LAYOUT_16x9` is 10 by 5.625 inches. Hex colors must have no `#`. "Gradient fills aren't supported, use a gradient image as the background instead." It cannot write theme colors (the skill patches the theme in a separate step). On a stacked bar chart `dataLabelPosition: outEnd` "corrupts the file". Default charts look bare and need explicit titles, labels, and colors. [anthropics/skills pptx SKILL.md](https://github.com/anthropics/skills/blob/main/skills/pptx/SKILL.md)
- The same skill: "Use `addChart()` for everything PowerPoint can chart", images only for types PowerPoint has no native form for (Sankey, network, chord). [anthropics/skills pptx SKILL.md](https://github.com/anthropics/skills/blob/main/skills/pptx/SKILL.md)
- python-pptx: latest version 1.0.2 released 2024-08-07, MIT, Python 3.8 to 3.12 classifiers. [PyPI](https://pypi.org/project/python-pptx/). Anthropic's skill treats it as optional with caveats: it cannot duplicate slides and `text_frame.text = "..."` drops formatting. [anthropics/skills pptx SKILL.md](https://github.com/anthropics/skills/blob/main/skills/pptx/SKILL.md)
- dom-to-pptx: MIT, v2.1.3, 404 stars, 177 commits, single primary author. Runs in a real browser, measures each element's final position and computed style, and places native PptxGenJS shapes and text boxes absolutely. Handles gradients, shadows, rich text, embedded fonts, tables, speaker notes via `data-pptx-notes`, and export onto an existing .pptx template. SVG is rasterized unless `svgAsVector: true` (then the user runs "Convert to Shape" in PowerPoint). Rounded images and some pseudo-elements become raster. Fonts blocked by CORS fall back to Arial. A headless CLI uses Puppeteer. The README says nothing about canvas charts staying editable. [dom-to-pptx GitHub](https://github.com/atharva9167j/dom-to-pptx)
- Marp CLI PPTX: regular output is rendered slide pages (images). `--pptx-editable` is experimental, needs a browser plus LibreOffice Impress, has lower reproducibility, may "throw an error or output the incomplete result" on complex styles, does not support presenter notes, and is not recommended when appearance matters. [Marp CLI README](https://github.com/marp-team/marp-cli/blob/main/README.md)
- Slidev PPTX: slides exported as images, text not selectable. [Slidev exporting guide](https://sli.dev/guide/exporting) (search summary)
- LibreOffice as a renderer: Anthropic's skill uses it headless to turn a .pptx into PDF for visual checks, and warns that it substitutes fonts, so text-fit is approximate for fonts outside a safe list (Arial, Calibri, Cambria and similar). [anthropics/skills pptx SKILL.md](https://github.com/anthropics/skills/blob/main/skills/pptx/SKILL.md)
- A vendor how-to on converting HTML slides to PPT lists two routes (print to PDF then convert, or dom-to-pptx) and states that HTML conversion never comes out perfectly. [WPS](https://www.wps.com/topic/how-to-convert-html-slides-to-fully-editable-ppt/) (search summary, vendor content)

**Anthropic's html2pptx workflow (changed)**
- Earlier versions of Anthropic's pptx skill, still visible in third-party mirrors, told the model to write one HTML file per slide and run an `html2pptx.js` library to convert each into a PptxGenJS slide, with the layout matching the HTML body size. [mirror of the older skill](https://mcpservers.org/agent-skills/anthropic/pptx) (search summary)
- The current SKILL.md in the official repository (read 2026-12-15) no longer describes any HTML pipeline. New decks are written directly as PptxGenJS scripts, existing decks are edited as raw OOXML (unzip, edit XML, rezip, validate). [anthropics/skills pptx SKILL.md](https://github.com/anthropics/skills/blob/main/skills/pptx/SKILL.md)

**How products do it**
- Claude: three routes. (1) File creation, where Claude runs code in a sandbox and returns a real .pptx (the skill above). (2) Claude Slides, a template artifact edited on a canvas, whose decks "export to PowerPoint, PDF, or Google Slides". (3) Claude for PowerPoint, a Microsoft 365 add-in that edits the open deck and makes native charts. [Claude Help Center](https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them), [eesel review](https://www.eesel.ai/blog/claude-slides)
- Claude Slides dates conflict: one source says launched 2026-09-16 and out of beta 2026-10-08 on all plans, another describes it as a paid-plan beta. One reviewer notes an exported PowerPoint or PDF loses some of the live artifact's interactive behavior. [deckary](https://deckary.com/blog/claude-slides), [eesel review](https://www.eesel.ai/blog/claude-slides) (search summaries)
- Gemini Canvas: export a generated presentation to Google Slides, PowerPoint, or PDF. [Google Cloud docs](https://docs.cloud.google.com/gemini/enterprise/docs/assistant-canvas) (search summary)
- Gamma: official help says exports follow Present Mode so layouts can differ from the editor, fonts can be substituted (Google Slides ignores embedded fonts), and a "Zoom to fit" toggle affects charts and diagrams. Users report exported decks that "looked nothing like" the Gamma version, and staff acknowledged multi-series line charts do not always export cleanly. [Gamma help](https://help.gamma.app/en/articles/15939201-why-doesn-t-my-exported-pdf-or-powerpoint-match-what-i-see-in-gamma), [Gamma ideas board](https://ideas.gamma.app/ideas/p/improve-powerpoint-and-google-slides-export-quality) (search summaries)
- Presenton: Apache 2.0, FastAPI backend plus Next.js frontend, HTML and Tailwind templates, export to PPTX ("fully editable" per its README), PDF, and PNG through an `export_as` API field. [Presenton README](https://github.com/presenton/presenton), [Presenton API docs](https://docs.presenton.ai/api-reference/v3-presentation/export-a-presentation.md)
- Manus: moved from web-format slides converted on export to native .pptx generation because conversion caused formatting issues. A third-party review still reports misaligned charts and blank slides on export. [Manus blog](https://manus.im/blog/manus-ppt-slides), [Plus AI review](https://plusai.com/blog/manus-ai-slide-generator-review) (search summaries)
- Genspark: HTML slides converted to PPTX on export, with ongoing fixes for fonts, images, and layer order. [Genspark changelog](https://www.genspark.ai/docs/ai_slides_changelog) (search summary)
- Kimi Slides: exports PowerPoint, Google Slides, or PNG. Reviews say charts and simple graphics arrive as native editable objects, with post-export cleanup usually needed for missing fonts and cropped images. Not confirmed against vendor docs. [Kimi](https://www.kimi.com/features/slides), [layer3labs guide](https://www.layer3labs.io/guides/kimi-k3-for-presentations) (search summaries)
- Z.ai slides: PDF export only, PPTX "coming soon" per docs of unknown date. [Z.ai docs](https://docs.z.ai/guides/agents/slide) (search summary)

### Inferences

**Comparison**

| Approach | Editable text | Native charts | Fidelity to the HTML look | Runs where | Notes |
|---|---|---|---|---|---|
| PptxGenJS from a slide outline | Yes | Yes (`addChart`) | Not applicable, it is its own layout | Node worker or browser | Recommended. No browser needed. |
| python-pptx from an outline | Yes | Yes | Not applicable | Python only | No release since 2024-08. Wrong language for this stack. |
| dom-to-pptx on rendered slide HTML | Yes (absolute text boxes) | No (SVG or raster) | High for simple layouts | Needs a browser (client or headless) | Small single-maintainer project. Every element is a loose box, so editing in PowerPoint is clumsy. |
| Marp default, Slidev default, screenshot per slide | No | No | Pixel perfect | Needs a browser | Good as an "exact look" option. |
| Marp `--pptx-editable`, LibreOffice conversion | Partly | No | Low, self-described | Needs LibreOffice (heavy image) | Experimental. Avoid. |
| Raw OOXML editing | Yes | Yes | n/a | Anywhere | Only for editing existing decks or templates. Too low-level to start with. |

- "Genuinely editable" should mean: titles and bullets are real text placeholders, charts open PowerPoint's chart data editor, notes are in the notes pane. Only the outline-driven PptxGenJS route (and python-pptx) meets all three.
- What is lost on that route: the exact look of the HTML artifact (custom fonts, gradients, CSS layout, animation, interactivity). The deck looks like the deck template, not like the page. That is acceptable and arguably desirable, since a slide is a different medium.
- PptxGenJS risk profile: MIT and widely used, but 240 open issues and 84 open pull requests suggest slow maintainer throughput. The known sharp edges (no gradient fills, theme colors, the stacked-bar label bug that corrupts files) are avoidable by rendering only from a fixed set of layouts the team has tested, never from model-written PptxGenJS code.
- Validate every generated deck before handing it to the user: at minimum open it with a zip reader and check it parses. If LibreOffice is ever added to the worker, converting to PDF doubles as a validity check and a preview.
- PptxGenJS runs in the browser, so PPTX export can ship with no server work at all: the client holds the outline JSON, builds the file, and triggers a download. This avoids any Vercel or Railway load.
- A cheap "exact look" companion: screenshot each slide of the HTML deck with the same Playwright worker and place each image full-bleed on a slide, with the outline's text in the speaker notes so the deck is still searchable.

### Gaps
- pptx-automizer was not researched.
- Beautiful.ai export behavior was not found.
- ChatGPT's presentation path was not researched beyond Canvas.
- Presenton's actual PPTX export internals (which library, whether it measures the DOM) could not be confirmed from the README or docs. Its "fully editable" claim is the vendor's.
- PptxGenJS latest release version and date were not visible on the fetched repo page.
- I did not run any of these libraries. Fidelity statements come from READMEs and vendor or user reports.

---

## B4. Is the cleanest architecture a single intermediate content model, and what must be done on day one to keep that door open?

### Takeaway
Yes for slides and PowerPoint, no for the page itself. Keep letting the model write freeform HTML for the page (that is the product's appeal), but require a few structural conventions in that HTML so a small content model can be extracted or regenerated later. Converting finished freeform HTML into editable slides after the fact is the path that vendors report as painful.

### Cited Findings
- Manus abandoned "generate in a web format, convert to .pptx on export" because of formatting issues. [Manus blog](https://manus.im/blog/manus-ppt-slides) (search summary)
- Genspark's HTML-first pipeline needs continuing PPTX export fixes. [Genspark changelog](https://www.genspark.ai/docs/ai_slides_changelog) (search summary)
- Gamma's own help center has an article titled around exports not matching what users see in Gamma. [Gamma help](https://help.gamma.app/en/articles/15939201-why-doesn-t-my-exported-pdf-or-powerpoint-match-what-i-see-in-gamma) (search summary)
- Anthropic moved its pptx skill from an HTML-to-PPTX converter to writing slide structure directly with PptxGenJS, with charts passed as data. [anthropics/skills pptx SKILL.md](https://github.com/anthropics/skills/blob/main/skills/pptx/SKILL.md), [older mirror](https://mcpservers.org/agent-skills/anthropic/pptx)
- Claude's template artifacts export one source to many targets: docs to Word, PDF, Markdown, HTML, plain text, and Google Docs. Decks to PowerPoint, PDF, or Google Slides. Designs to .zip, PDF, PowerPoint, or standalone HTML. [Claude Help Center](https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them)
- Presenton keeps content (outline) apart from design (HTML and Tailwind templates) and exports PPTX, PDF, and PNG from the same presentation. [Presenton README](https://github.com/presenton/presenton)
- dom-to-pptx shows the data-attribute convention working in practice (`data-pptx-notes`). [dom-to-pptx GitHub](https://github.com/atharva9167j/dom-to-pptx)

### Inferences
- Two honest architectures:
  - Lean: the page is freeform HTML. PDF comes from print CSS. Slides and PPTX are produced by a second cheap model call that reads the artifact and writes a slide outline, which trusted renderers turn into an HTML deck and a PptxGenJS file. No shared content model is stored. Each export is a one-way derivation.
  - Ambitious: every artifact is generated as content model first (sections, headings, key numbers, chart specs, notes) and the page, deck, PPTX, and PDF are all renderings of it. Maximum consistency, free re-export, but the page loses the freeform "the model designed this for me" quality, and it is a much bigger build.
- The lean path is the right start, provided day-one template rules make the second call reliable and keep the ambitious path open:
  1. Semantic sections: every top-level block is `<section id="..." data-section="summary|metric|chart|table|text|timeline">` with one heading element.
  2. Data as JSON: all numbers and chart series live in one `<script type="application/json" id="artifact-data">` block (see A5). Charts are drawn from it by script, never as hand-placed SVG paths or hard-coded canvas calls.
  3. Chart specs: each chart element carries `data-chart-type` and `data-series` (a key into the data block), so a PPTX exporter can call `addChart` with the same data.
  4. Key numbers: big stats marked `data-stat` with `data-label`, so "big number" slides can be built without the model.
  5. Print CSS and a ready flag included in the base template (see B1).
  6. Optional `data-notes` on a section for speaker notes.
- With those six rules, a no-model "basic deck" is even possible: one slide per section, title from the heading, chart from the chart spec. The model call then only improves the story (ordering, trimming, speaker notes).
- These rules cost prompt tokens and a validator, nothing else. They also directly serve part A: stable IDs make patches match (A1, A2), the data block makes refresh free (A5), and section markers power the picker (A4).

### Gaps
- No source found that measures compliance of cheap models with structural conventions like these over long HTML outputs. A small free check (parse the HTML, count sections, confirm the data block parses) should gate every generation.
- No public description of the internal content model of Gamma, Beautiful.ai, Kimi, or Claude Slides.

---

## B5. Other export targets worth a toggle later, and which are nearly free

### Takeaway
A standalone .html download and an embed snippet are close to free because the artifact already is a single file. PNG needs a real browser to look right, so it comes for free only once the Playwright worker for PDF exists. Markdown or Doc export is only clean if the artifact follows the section conventions.

### Cited Findings
- Claude exports: docs to Word, PDF, Markdown, HTML, plain text, Google Docs. Designs to .zip, PDF, PowerPoint, standalone HTML. Animations to MP4. Legacy artifacts offer view code, copy, and download. [Claude Help Center](https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them)
- Anthropic's product page lists PowerPoint, PDF, and HTML downloads plus Google Slides export for artifacts. [claude.com artifacts](https://claude.com/features/artifacts) (search summary)
- Marp CLI writes one PNG or JPEG per slide with `--images`, with a scale factor option. [Marp CLI README](https://github.com/marp-team/marp-cli/blob/main/README.md)
- Kimi Slides offers PNG export. Presenton's API accepts `export_as` of pptx, pdf, or png. [Kimi](https://www.kimi.com/features/slides), [Presenton API docs](https://docs.presenton.ai/api-reference/v3-presentation/export-a-presentation.md) (search summaries)
- Client-side DOM-to-image rendering (html2canvas) "doesn't render everything perfectly" and hits canvas size limits. [html2pdf.js GitHub](https://github.com/eKoopmans/html2pdf.js)
- Cloudflare Browser Rendering bills quick actions by browser time only, at $0.09 per browser hour after the included 10 hours. [Cloudflare pricing](https://developers.cloudflare.com/browser-rendering/pricing/)
- Legacy Claude artifacts can be remixed by copying the code into a new chat, and the copy is independent of the original. [Claude Help Center](https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them)

### Inferences

| Target | Effort | Why |
|---|---|---|
| Standalone .html download | Nearly free | Serve the stored source with a download header. Works offline only if the template inlines its scripts and styles or pins CDN links, so decide that rule on day one. |
| Copy source / duplicate as new artifact | Nearly free | New artifact row whose first version points at the old version as parent. |
| Embed code | Cheap | An `<iframe>` snippet pointing at a public, sandboxed artifact URL. Requires a share and permission model, which is the real work. |
| Print / Save as PDF | Nearly free | Print stylesheet plus `window.print()` (B1). |
| PNG for social sharing | Free once the Playwright worker exists | `page.screenshot` at a fixed 1200 by 630 or full page. Avoid client-side html2canvas for the same fidelity reasons as html2pdf.js. Also gives link-preview thumbnails. |
| Markdown or Doc export | Cheap if conventions hold | Walk the sections: heading, text, tables to Markdown tables, charts as the underlying data table. No model needed. Without the conventions it needs a model call. |
| Web deck, PPTX | One cheap model call plus trusted renderers | B2 and B3. |
| Google Slides | Later | Upload the generated .pptx through the Drive API with conversion. Font substitution applies (Gamma's note). |
| MP4 / animated | Skip | Separate product area. |

- The PNG export must never be produced by an image-generation model. It is a browser screenshot of the user's own artifact.
- Order that gives the most value for the least work: standalone .html and print-to-PDF first (no infrastructure), then PPTX from an outline rendered in the browser with PptxGenJS (no infrastructure), then the Playwright worker job, which unlocks one-click PDF, PNG, thumbnails, and the screenshot deck all at once.

### Gaps
- No usage data found on which export formats users of artifact products actually use most.
- Google Slides import fidelity for PptxGenJS-generated files was not researched.
- Whether artifacts should inline dependencies or use CDN links (for offline .html) is a template decision not covered by any source here.
