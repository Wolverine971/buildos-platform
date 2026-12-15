# DeepSeek can ship artifacts, given a harness

**Yes.** A cheap DeepSeek model can write Claude-style pages (one self-contained HTML file, interactive, shareable), and plenty of products already do it with open models. Nobody sells a drop-in kit, because the core is small: every team wrote its own parser plus a locked browser frame in a few files. The model BuildOS chat already runs (DeepSeek V4.1 Flash) ranks **22 of 169** on the main public HTML board at about **11 cents per task**, against $3.08 for Claude Sonnet 5.5. A second board puts it further back on looks, and BuildOS's own code records Flash doing badly on long drafting, so quality is plausible, not proven. **No paid model test was run for this report.** The recipe that Anthropic, Google, OpenAI and Vercel all converged on is: the app owns the page shell, the look and the numbers, and the model only fills in the body. Safety comes from three cheap browser locks, not from scanning the code. A page should cost **under 1.5 cents** to write (estimate from list prices). Recommendation: ship one lane first (a model-written page inside a BuildOS shell, shown in a locked frame, private by default) and build every other capability as a switch that starts off.

```
chat asks for a page  ->  short brief  ->  separate "page writer" model call
  ->  free checks (one auto-fix)  ->  saved version  ->  card in chat  ->  locked frame
```

## The evidence on DeepSeek: strong on one board, middling on another

The boards disagree, so here are all of them.

| Evidence | DeepSeek V4.1 Flash | For scale | How to read it |
|---|---|---|---|
| Arena WebDev, HTML only, Dec 13 2026 ([source](https://arena.ai/leaderboard/code/webdev/html/models/deepseek-v4.1-flash-20261017-max-wzul)) | Rank 22 of 169, score 1,678, at maximum thinking | Claude Opus 5 at 1,682. Claude Fable 5.2 at 1,782 ([board](https://arena.ai/leaderboard/code/webdev/html)) | Level with a last-generation top Claude on HTML. HTML is its best category, ahead of React. |
| Arena WebDev overall ([source](https://arena.ai/leaderboard/code/webdev)) | 1,656 at $0.11 per task | Claude Sonnet 5.5: 1,771 at $3.08 | A 115 point gap. By standard Elo math (the note-taker's arithmetic, not the board's) voters pick DeepSeek about 1 time in 3. |
| Design Arena, third-party mirror, Dec 15 ([source](https://modelgrep.com/best/design/radixark)) | 1346, tied 22nd (snapshot one day old, few votes) | Fable 5.2 1413. Muse Ember 1.1 1404. Sonnet 5.5 1363 | Further back on pure looks. A same-priced model (Muse Ember 1.1) scores higher here. |
| OpenDesign Arena, one outlet, Sept 2026 ([source](https://decrypt.co/377917/deepseek-openai-gpt-6-astra-design-benchmark)) | 81.2 at 2.3 cents per design. 57.7% ready with no revision | GPT-6 Astra 82.7 at $1.61. Fable 5.1 80.3 at $3.66 | About 4 pages in 10 need a fix pass from any model, cheap or not. |
| Older DeepSeek ([source](https://arena.ai/leaderboard/code/webdev/html/models/deepseek-v3.2-4fxj)) | V3.2: rank 151 of 169 | Below Claude Haiku 4.5 | "DeepSeek" is not one quality level. Only the V4.1 generation is good at this. |
| BuildOS's own code (`apps/worker/src/workers/agentic-chat/tools/document-drafter-port.ts:10-17`) | Flash drafts "came back unchanged for five" of seven questionnaires, and got 9 of 38 wrong against 1 of 20 for GPT-6 Luna | Long hidden thinking stalled a chat twice | The only in-house evidence on long output is negative. It is why the document drafter runs on Luna today. |

- **Prices disagree too.** DeepSeek's own page: $0.15 in, $0.60 out per million tokens off-peak, double at peak hours ([source](https://api-docs.deepseek.com/quick_start/pricing)). OpenRouter lists $0.15 / $0.60 ([source](https://openrouter.ai/api/v1/models)). The repo's price table says $0.30 / $1.20 (`packages/smart-llm/src/model-config.ts:122-126`). Whether OpenRouter passes on the peak doubling is unconfirmed.
- **Speed is unknown.** One tester reports 300 to 400+ tokens per second ([source](https://www.mindstudio.ai/blog/deepseek-v4-1-flash-hands-on-test)). An older review called speed a weakness. A page could take 20 seconds or 2 minutes. Measure before designing the wait.

## 1. Nobody packages this, but seven chat apps already ship it

Seven open-source chat apps ship a working version, and almost all do the same thing: the model writes HTML and the app drops it into a locked frame. Claude itself now describes an artifact as "a single HTML page" ([source](https://code.claude.com/docs/en/artifacts)).

| Borrow from | What to take | State | Fit for BuildOS |
|---|---|---|---|
| [Hugging Face chat-ui](https://github.com/huggingface/chat-ui) | Tag format, a parser that forgives cheap-model slips, frame settings, error capture with "ask to fix", find-and-replace edits, a real-model test script ([parser](https://github.com/huggingface/chat-ui/blob/HEAD/src/lib/utils/artifacts.ts), [frame](https://github.com/huggingface/chat-ui/blob/HEAD/src/lib/utils/previewSrcdoc.ts), [test script](https://github.com/huggingface/chat-ui/blob/HEAD/scripts/artifact-real-eval.ts)) | Apache-2.0, SvelteKit, active | **Closest match. Read its five files first.** |
| [Datasette Apps write-up](https://simonwillison.net/2026/Jun/18/datasette-apps/) | The simplest safe recipe: one HTML file, a scripts-only frame, a no-network rule, a private message channel | Blog post, June 2026 | The design below is essentially this. |
| [DeepSite](https://huggingface.co/spaces/enzostvs/deepsite/blob/main/lib/prompts.ts) | Prompts and search-and-replace edit markers written for DeepSeek-class models | MIT, config last touched Feb 2026 | Read for prompts only. |
| [LlamaCoder](https://github.com/Nutlope/llamacoder/blob/HEAD/lib/constants.ts) | Proof that a shipped "open source Claude Artifacts" falls back to DeepSeek V4.1 Flash | MIT, whole Next.js app | Read only. |
| [LobeHub prompt](https://github.com/lobehub/lobehub/blob/HEAD/packages/builtin-skills/src/artifacts/content.ts) | The rule for "small inline preview" versus "full page" versus "published report" | License has commercial terms | Copy the idea, not the code. |
| [json-render](https://github.com/vercel-labs/json-render), [OpenUI](https://github.com/thesysdev/openui) | Svelte 5 kits for a second lane: the model writes a small spec, the app draws it with its own components, nothing model-written runs | Apache-2.0 and MIT. Vercel called json-render "experimental" at launch ([source](https://www.infoq.com/news/2026/03/vercel-json-render)) | Later lane. Svelte package maturity not checked. |
| [Open WebUI advisories](https://github.com/open-webui/open-webui/security/advisories/GHSA-4vrc-m9ch-6m3r) | What not to do: one wrong frame setting, repeated, caused several 2026 account-takeover bugs | Custom license | Learn from the bugs. |

Skip these: in-browser React bundlers (Sandpack has had no push since April 2025, [source](https://github.com/codesandbox/sandpack)), cloud sandboxes like E2B (paid, and shared links expire within 24 hours, [source](https://github.com/e2b-dev/fragments/blob/HEAD/app/actions/publish.ts)), and MCP Apps (it standardises pre-written tool screens, not model-written pages).

## 2. Three browser locks make model-written JavaScript safe enough

Two things are truly dangerous: model-written script running as the signed-in user (account takeover), and a public link on a trusted domain being used to fool strangers. In the last two years no incident came from the browser's frame being broken. Every one was a product mistake next to the frame.

| Lock | Plain words | What it stops |
|---|---|---|
| **1. Locked frame** (`sandbox="allow-scripts"`, never `allow-same-origin`) | The page can run scripts but has no identity, so it cannot see BuildOS cookies, storage or the app page ([MDN](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe)) | Account takeover. This exact mistake hit Open WebUI ([advisory](https://github.com/open-webui/open-webui/security/advisories/GHSA-4vrc-m9ch-6m3r)). |
| **2. No-network rule** (a Content-Security-Policy, the browser's list of what a page may load or contact, starting at `default-src 'none'`) | The page cannot call out. Images and fonts must be embedded | Data leaving, tracking pixels. A fake login form has nowhere to send the password. Script inside the frame cannot remove the rule ([test](https://simonwillison.net/2026/Apr/3/test-csp-iframe-escape/)). |
| **3. Nothing secret goes in** | No login, key or live API inside the page. Data is a frozen copy the owner chose | A tricked page has nothing to steal. Claude keeps tokens in the parent page for the same reason ([source](https://pluto.security/learn/inside-claude-artifacts-how-your-agent-publishes-to-the-web/)). |

Three cheap habits complete it:

- **Libraries are pasted in by the server** from a short pinned list. No CDN in the rule list. An allowed YouTube script host was one link in the October 2026 ChatGPT account takeover ([source](https://www.parameter.ai/labs/we-found-a-gap-at-openai)).
- **A tiny message bridge.** The app listens only to that one frame, accepts a few typed messages (height, error, picked section) and never inserts what it receives as HTML. A sloppy listener was the other link in that ChatGPT chain.
- **Share-page hygiene.** Private by default, unguessable link, hidden from search engines, an app-drawn banner ("made by a user with AI, not by BuildOS"), a Report link, instant unshare, an admin kill switch. A disclaimer alone does not work: a real Claude artifact posed as a download page in July 2026 and hit 29+ organizations ([source](https://www.huntress.com/blog/ai-attack-surface)).

Where the notes disagree, and the call:

| Question | View A | View B | Call |
|---|---|---|---|
| Frame permissions | chat-ui also allows forms and pointer lock | Security review: scripts only | Scripts only. |
| CDN libraries | Claude's docs list six allowed CDN hosts ([source](https://code.claude.com/docs/en/artifacts)) | A 2026 capture of Claude's live rule list shows no CDN host ([source](https://pluto.security/learn/inside-claude-artifacts-how-your-agent-publishes-to-the-web/)) | Paste libraries in. Zero outside hosts. |
| Separate domain | Most apps hand the code straight to a frame on their own site | Google and a production write-up say serve user pages from a second domain ([web.dev](https://web.dev/articles/securely-hosting-user-data), [write-up](https://hackernoon.com/three-security-boundaries-for-hosting-untrusted-ai-generated-html)) | In-app viewing: code handed straight to the frame is enough. Public links: wait for a cheap second domain, so one future coding slip cannot expose logins and so a phishing flag never lands on build-os.com. |

Not worth building at launch: a subdomain per page, the double-frame pattern, a model that scans pages for scams. Scanning the HTML is a lint and an abuse signal, never the lock.

BuildOS starting point: the app has no Content-Security-Policy and sends `X-Frame-Options: DENY` on every response (`apps/web/src/hooks.server.ts:781-798`), so a frame cannot load a BuildOS address but can take code directly. That is already the house pattern for email previews, minus scripts (`apps/web/src/lib/components/email-campaigns/EmailRenderFrame.svelte:28-39,60-65`).

## 3. The app owns the shell and the numbers, the model fills the body

A wrapper matters more than the model. In Vercel's tests raw frontier models produced error-free output 59% to 78% of the time, and the same models inside a harness reached 90% to 94% ([source](https://vercel.com/blog/v0-composite-model-family)).

| Practice | Why it helps a cheap model | Source |
|---|---|---|
| **App owns the shell.** Fixed head, BuildOS colors, print rules, one chart library. Model writes only the body and one small script | Fewer tokens, fewer ways to break, looks native | Anthropic wraps pages in its own skeleton at publish time ([leaked, unofficial](https://github.com/asgeirtj/system_prompts_leaks/blob/main/Anthropic/claude-code/skills/artifact-design/SKILL.md)) |
| **Named style tokens, not taste.** List the cliches to avoid (purple gradient hero, emoji headers, everything centered) | Anthropic's advice flipped from "be bold" in 2025 to "avoid the AI look, spend your boldness in one place" in 2026. Copy the 2026 version | [Anthropic cookbook](https://platform.claude.com/cookbook/coding-prompting-for-frontend-aesthetics), [frontend-design skill](https://raw.githubusercontent.com/anthropics/skills/main/skills/frontend-design/SKILL.md) |
| **Plain text out, with a hard end marker.** Never a page inside a JSON tool argument | Models write worse code inside JSON ([Aider](https://aider.chat/2024/08/14/code-in-json.html)). A missing end marker means the page was cut off, so do not show it | Gemini ends every file with an `eof` line ([leaked, unofficial](https://github.com/asgeirtj/system_prompts_leaks/blob/main/Google/gemini-4-hydrogen-neon-carbon.md)) |
| **Brief first, then build.** The chat model writes a short brief. A separate call writes the page | Keeps the chat model's small output budget free | Same Gemini source |
| **Numbers come from code.** The server counts. The model places values by name and never types a number | Removes made-up numbers from charts and tiles | "Every figure, chart and table comes from a dataset" ([leaked, unofficial](https://github.com/asgeirtj/system_prompts_leaks/blob/main/Anthropic/artifact-types/dashboard/SKILL.md)) |
| **One chart library, a copy-ready snippet, a chart-choice table** | One number is a tile, not a one-bar chart. No dual axis. More than about 7 categories is a table | [Leaked, unofficial](https://github.com/asgeirtj/system_prompts_leaks/blob/main/Anthropic/visualize.md) |
| **Tell it the screen.** Must read at about 400px wide | Phone and side-panel views work first time | Same artifact-design source |
| **Check, fix once, fall back.** | Raw model code fails about 10% of the time even for strong models ([Vercel](https://vercel.com/blog/how-we-made-v0-an-effective-coding-agent)) | Meta caps repair at three tries ([leaked, unofficial](https://github.com/asgeirtj/system_prompts_leaks/blob/main/Meta/muse-agent/skills/artifacts/references/verification.md)) |
| **Fixed prompt first, per-user content last** | DeepSeek caches the repeated start of a prompt automatically ([source](https://api-docs.deepseek.com/guides/kv_cache)), billed at $0.003 per million tokens off-peak ([prices](https://api-docs.deepseek.com/quick_start/pricing)), so a big shell-and-rules prompt is nearly free | DeepSeek docs |

Free checks, in order: end marker present, HTML parses, every section has an id, the data block parses, no outside addresses, then one load in a hidden locked frame in the user's own browser to catch console errors, a blank page and sideways overflow at phone width.

## 4. Five families of pages, and the most wanted are the easiest

The types that Anthropic, OpenAI and Google bothered to template are mostly views of data and write-ups, which are also the easiest to scaffold.

| Family | Examples | Where the content comes from | Difficulty |
|---|---|---|---|
| **Views of project data** | Status dashboard, timeline or roadmap, weekly review ("what shipped, what slipped"), workload charts, launch checklist | Numbers counted by BuildOS | Easiest |
| **Write-ups for other people** | Client update, meeting recap with owners, one-pager, kickoff brief, short deck | BuildOS data plus model prose | Easy |
| **Decision and thinking aids** | Options side by side, decision matrix with sliders, concept map, plan with risks | Model reasoning | Medium |
| **Explainers** | Concept explainer with a live diagram, quiz | Model reasoning | Medium |
| **Small tools** | Calculator, data crunch on a table or pasted CSV, triage board with an "apply" button | Model-written logic | Hardest, needs the most checking |

Precedents: [Thariq's 20 examples](https://thariqs.github.io/html-effectiveness/), [Claude Code docs](https://code.claude.com/docs/en/artifacts), [OpenAI's template names (leaked, unofficial)](https://github.com/asgeirtj/system_prompts_leaks/tree/main/OpenAI/Codex/plugins/openai-templates/skills).

**A page built from all of a project's data**, without blowing the budget:

1. The server runs fixed counts (by status, overdue, done per week, upcoming milestones) with the existing whole-project loader.
2. The model sees only field names, about 5 sample rows and the totals. Anthropic's own example of this pattern cuts 150,000 tokens to 2,000 ([source](https://www.anthropic.com/engineering/code-execution-with-mcp)).
3. The model returns layout and "put value X here" bindings.
4. The server pastes the full rows into the page as a data block. The model never reads or retypes hundreds of tasks.

Bonus: the same page can be refreshed with new data later at zero model cost.

## 5. Tweaks are search-and-replace first, full rewrite as the safety net

Every serious product ends up with a small targeted edit plus a full rewrite as fallback. DeepSeek's older chat models wrote valid search-and-replace blocks 98% to 99.6% of the time on Aider's board ([source](https://aider.chat/docs/leaderboards/)). That board is one generation old and has no V4 rows.

| Piece | How it works | Model cost |
|---|---|---|
| **Talk about the page** | Send the current saved page to the writer call every turn. Never trust an older copy in the chat. Claude's drift bug came from skipping this ([source](https://bramcohen.com/p/how-claude-web-is-broken)) | Under 0.5 cents, near zero when cached |
| **Small tweak** | Model returns "find this block, replace with that" in plain text, one whole section at a time. Apply all or nothing | About 0.3 to 0.5 cents, a few seconds |
| **If the block does not match** | Looser match, then one retry with a clear error and a fresh copy, then a full rewrite ([Aider](https://aider.chat/docs/troubleshooting/edit-errors.html)) | One more call |
| **Big change or vague ask** | Full rewrite | About 1 to 2 cents for a 1,200-line page |
| **Guard after every edit** | Page parses, no section vanished unasked, not suddenly much shorter, no "rest unchanged" filler | Free |
| **Versions** | Keep the full page for every version. Restore creates a new version. No version when nothing changed | Free |
| **Fix this error** | A small script the app adds at view time reports errors and blank pages. One click sends the error to the model. Claude ships this as "Try fixing with Claude" ([source](https://support.claude.com/en/articles/9487310-what-are-artifacts-and-how-do-i-use-them)) | One edit |
| **Point at a section** | In pick mode the frame reports which section was clicked. The chat shows a chip ("Editing: Revenue chart") | Free to add once every section has an id |
| **Edit text, refresh data** | Marked text is typed over directly. Data is refreshed by swapping the data block | **No model call** |

Costs are arithmetic from DeepSeek's peak list prices, not measurements. Wait time matters more than price: a full rewrite of a long page takes roughly 1.5 to 4 minutes at an assumed 60 to 150 tokens per second, or well under a minute if the 300+ figure holds.

One BuildOS-specific point: tool results are trimmed to about 6,000 characters before the chat model sees them (`packages/agentic-chat-runtime/src/loop/tool-payload-compaction.ts:27`), so it cannot re-read a page. Tweaks must go through the same separate writer call, which gets the saved page directly.

## 6. Slides and PowerPoint come from an outline, PDF from the print button

Do not convert a finished page into slides. Manus dropped that approach because of formatting problems ([source](https://manus.im/blog/manus-ppt-slides)), and Anthropic's own PowerPoint skill no longer uses HTML at all ([source](https://github.com/anthropics/skills/blob/main/skills/pptx/SKILL.md)). Have the model write a short slide outline and let trusted templates draw it.

| Target | How | New infrastructure | Money |
|---|---|---|---|
| **Download .html** | Serve the saved page as a file | None | Free |
| **PDF (step 1)** | Print rules baked into the shell plus the browser's own Print. Real selectable text | None | Free |
| **Slideshow** | One cheap model call writes an outline (layout, title, bullets, big number, chart by data key, notes). A BuildOS deck template draws it | None | A fraction of a cent |
| **PowerPoint** | Same outline, drawn by [PptxGenJS](https://github.com/gitbrent/PptxGenJS) (MIT) in the user's browser. Real editable text and real charts | None | Free after the outline |
| **One-click PDF, picture for social, thumbnails** | A headless browser. Either on the Railway worker (needs a new build with browser libraries, about 1 GB memory, [guide](https://docs.railway.com/guides/playwright)) or Cloudflare's PDF service ([pricing](https://developers.cloudflare.com/browser-rendering/pricing/)) | Yes | Railway memory, or about $5 a month plus $0.09 per browser hour, with a third party seeing user content |
| **Google Slides** | Upload the .pptx | Later | Not researched |

- Avoid html2pdf.js: it makes a blurry picture with no selectable text ([source](https://github.com/eKoopmans/html2pdf.js)).
- A "picture" export is a browser screenshot of the user's own page. It never uses an image-generation model.
- The trade: the PowerPoint looks like the deck template, not like the page. Editable and pixel-identical cannot both be had.

## 7. It plugs into the chat-card rail with one new writer call

The closest existing pattern is the "changes to several documents" card: the chat model names the job, a second model call writes the long text, and the chat model gets one line back.

| Need | Reuse | Where | New work |
|---|---|---|---|
| Chat tool that asks for a page | Card tools are registered as reads, so there is no reviewer cost | `packages/agentic-chat-runtime/src/catalog/registry.ts:95-96`, `packages/agentic-chat-runtime/src/tools/shared-read-dispatch.ts:125-135`, `apps/worker/src/workers/agentic-chat/provider/tool-surface.ts:353-354` | New tool with small arguments only (title, kind, brief, data source) |
| Separate call that writes the page | Document drafter | `apps/worker/src/workers/agentic-chat/tools/document-drafter-port.ts:27-46,96-113`, `packages/agentic-chat-runtime/src/tools/document-drafter.ts:46-54` | New "page writer" with its own output cap and a plain-text answer. Own model lane in `packages/smart-llm/src/model-config.ts:1129-1144` |
| Card in the chat | Card envelope. Long text fetched by id, never in the stream | `packages/shared-agent-ops/src/chat-cards/proposal-card.ts:91-165`, `apps/web/src/routes/api/chat/proposal-cards/[id]/details/+server.ts`, `apps/web/src/lib/components/agent/ProposalCard.svelte` | New card kind and Svelte body. A card entry is capped at 64 KiB (`apps/worker/src/workers/agentic-chat/stream/stream-payload-budget.ts:29-39`) |
| Where pages live | Version history pattern (full snapshots, restore) | `packages/shared-agent-ops/src/ontology/versioning.service.ts:9-37`, `apps/web/src/lib/components/ontology/DocumentVersionHistoryPanel.svelte` | Two new tables (page, page version). Not a document: the Markdown renderer strips script, style and iframe (`apps/web/src/lib/utils/markdown.ts:30-59`) and saved-text checks reject some tags (`packages/agentic-chat-runtime/src/loop/durable-text-validation.ts:15-41`) |
| Locked frame | Email preview frame | `apps/web/src/lib/components/email-campaigns/EmailRenderFrame.svelte:28-39,60-65` | First frame in the app that runs scripts. Needs the message bridge and error reporter |
| Project and table data | Whole-project loader, table load and query, the compact project form | `packages/shared-agent-ops/src/ontology/project-graph-loader.ts:261-350`, `packages/shared-agent-ops/src/tables/index.ts:6-20`, `packages/agentic-chat-runtime/src/context-finder/packets.ts:1-8` | A "data pack" builder: fixed counts plus a small sample for the model |
| Look and feel | Inkprint colors as standalone CSS | `apps/web/src/lib/styles/inkprint.css:10-74`, `apps/web/static/design-library/inkprint-textures/` | Hand-written shell. No chart library is bundled today (`apps/web/package.json:169-172`), so one must be picked and pasted in |
| Sharing | Document share links (hashed tokens, levels, invited people, hidden from search) | `apps/web/src/lib/server/document-share.service.ts:18-22,84-125`, `apps/web/src/routes/(public)/d/[token]/+page.server.ts:1-22` | Copy the scheme. The reader page stays trusted and frames the page |
| Switches | Env flag that mounts a tool, per-user flag table, admin page | `apps/web/src/lib/services/agentic-chat-v2/scaffold-variant.ts:26-32,133-140`, `apps/web/src/lib/utils/feature-flags.ts:21-47`, `apps/web/src/routes/admin/feature-flags/+page.server.ts:8,48-80` | New flag names, plus a kill switch that needs no redeploy (none exists) |
| Cost tracking | Per-call usage log with an operation type, per-call dollar cap | `packages/shared-types/src/database.types.ts:16980-17021`, `packages/smart-llm/src/spend-guard.ts:36-70` | One new operation type. A daily cap is a count over it |
| Exports | Raw downloads, and queue job plus private storage plus signed link | `apps/web/src/routes/api/onto/tables/[id]/export.csv/+server.ts:28-37`, `apps/worker/src/workers/export/userDataExportWorker.ts:1-9` | Nothing in the repo makes a PDF, a PowerPoint or a screenshot |
| Phone | Native cards. Unknown card kinds are simply hidden | `apps/mobile/src/lib/chat/proposals.ts:2-9,30-38`, `apps/mobile/src/app/chat.tsx:254-255` | Later: a card with Open that launches a link. No WebView in the app |

Hard limits the design respects:

- **The page cannot be a chat tool argument.** The chat model's pass is capped at 12,000 tokens shared with hidden thinking, and a tool argument over 64 KiB fails for good (`apps/worker/src/workers/agentic-chat/provider/output-budget.ts:11`, `apps/worker/src/workers/agentic-chat/provider/stream-tool-calls.ts:99-102`).
- **A slow page blocks the chat worker**, which handles one job at a time by default (`docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:102-112`). The drafter precedent allows 180 seconds (`apps/worker/src/workers/agentic-chat/tools/execution-adapter.ts:163-170`).
- **Deploy the worker before the web turns the tool on** (`docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:25-29,185-186`).
- **Hosts must not keep data, and models are chosen in code** (`apps/worker/src/workers/agentic-chat/host/config.ts:60-64`, `docs/architecture/AGENTIC_CHAT_ARCHITECTURE.md:213-216`).
- **"Artifact" is taken.** In code it already means the frozen input of a chat turn (`supabase/migrations/20260801010000_agentic_chat_worker_phase2a_trust_foundation.sql:157`). Use "page" for tables, tools and types, whatever the product calls it.

## 8. Sixteen switches from day one, plus two safety dials

How they work: one small "what is on for this user" object, built once per request from web env flags and per-user rows in `feature_flags`. The worker always ships every handler, and the web decides what to mount, exactly like today's chat tool flags.

| # | Switch | What the user gets when on | Lean launch | Needs first |
|---|---|---|---|---|
| 1 | Pages in chat (master, plus a per-user beta list) | "Make me a page" works | **On** for the beta list | Nothing |
| 2 | Project data in pages | Pages built from a project's real numbers | **On** | 1 |
| 3 | Table data in pages | Data analysis over a BuildOS table | Off | 1 |
| 4 | Auto-fix once | Broken pages repair themselves one time | **On** | 1 |
| 5 | Tweak by chat, with versions | "Make the chart blue", undo, restore | **On** | 1 |
| 6 | Point at a section | Click a section, then say what to change | Off | 5 |
| 7 | No-model edits | Type over text, "refresh with latest data" | Off | 2 |
| 8 | Share with invited people | People who sign in can view | **On** | 1 |
| 9 | Public link | Anyone with the link can view | Off | 8, second domain |
| 10 | Download and print | .html file, Print to PDF | **On** | 1 |
| 11 | Slideshow view | Page becomes an arrow-key deck | Off | 1 |
| 12 | PowerPoint download | Editable .pptx | Off | 11 |
| 13 | One-click PDF and picture | Real download button, social picture, thumbnails | Off | Headless browser |
| 14 | Built-in blocks lane | Instant dashboards drawn by BuildOS components, no model-written script | Off | Component catalog |
| 15 | Phone card | Card with Open on the iPhone app | Off | 8 or 9 |
| 16 | Premium writer model | A "best quality" option on a stronger model | Off | 1 |

Two dials that are not on/off: a **daily page cap per user**, and a **sharing kill switch** stored in the database so it works without a redeploy.

## What is not verified

| Claim | Status |
|---|---|
| DeepSeek V4.1 Flash writes good long HTML inside this harness | **Not tested. No paid run was made.** Public boards say plausible. In-repo evidence on long drafting is negative. |
| The Arena rank holds at BuildOS's settings | Unverified. The rank was earned at maximum thinking. DeepSeek's docs say thinking can be turned off. The repo says DeepSeek ignores thinking limits through OpenRouter (`apps/worker/src/workers/agentic-chat/provider/openrouter-client.ts:112-117`). |
| Speed and wait time | Unverified. Sources disagree (see above). |
| The model follows the page rules (end marker, section ids, numbers only in the data block) | Unmeasured for any cheap model. |
| Search-and-replace reliability | Measured on DeepSeek V3-era models and general code, not V4.1 and not HTML. |
| Cost per page and per edit | Arithmetic from list prices, assuming thinking is off. |
| Two browser behaviors (whether a frame given code directly shares a process with the app, and whether the app can stop a frame navigating away) | Not re-checked. A free one-hour test page in Chrome, Safari and Firefox settles both. |
| Leaked vendor prompts | Unofficial and possibly partial. Used for patterns, not as fact about current products. |
| Security CVE numbers in the notes | Pointers only. Confirm on the linked advisory before quoting. |
| Size of a whole-project data pack, and whether the Railway image can run a browser | Not measured, no queries or builds were run. |

## Recommended design

One lane first: a model-written page inside a BuildOS shell.

1. **Ask.** A new chat tool takes small arguments: title, kind, a short brief, a data source. It needs no approve click, because making a page changes nothing in the project.
2. **Data pack.** The server builds fixed counts and lists for the project (or a table) and a small sample for the model.
3. **Write.** A separate page-writer call gets the cached shell rules, the brief, the sample and field names. It returns plain text between a start tag and an end marker: body markup plus one small script.
4. **Page rules, fixed on day one** (they cost only prompt tokens and a checker, and they keep every later door open):
   - every block is a section with a stable id and a type,
   - every number lives in one data block the server fills,
   - charts name their type and data key, big numbers are marked,
   - print rules and a "ready" signal live in the shell.
5. **Check.** Free checks, one auto-fix pass, then fall back to a plain table view of the same data.
6. **Save.** New page and page-version tables. Full page per version.
7. **Show.** A small card in chat opens the page in a locked frame (scripts only, no-network rule, app-drawn border and label). The HTML is fetched by id, never streamed.
8. **Tweak.** The same writer call gets the saved page and returns search-and-replace blocks, with a full rewrite as the net.
9. **Share and export.** Private by default. Invite people who sign in. Download .html and Print to PDF.
10. **Meter.** One new operation type in the usage log, a daily cap per user.

## Lean and ambitious

**Lean:** steps 1 to 10 with switches 1, 2, 4, 5, 8 and 10 on. No new domain, no new vendor, no browser on the worker. One migration, one new tool, one writer call, one frame component, one shell.

**Ambitious:** everything in lean, plus public links on a second domain with banner, Report and kill switch, point-at-section, no-model edits, slideshow and PowerPoint, one-click PDF and pictures, the built-in blocks lane, a phone card, a premium model option, and a live preview that fills in while the page is written (moved to a background job so it never blocks chat).

| | Lean | Ambitious |
|---|---|---|
| What a user can do | Ask for a page, tweak it, restore versions, invite people, download, print | All of that, plus public links, slides, PowerPoint, pictures, instant dashboards, phone |
| New money | Model spend only, about $4 to $15 per 1,000 pages (estimate) | Plus a domain, a second Vercel project, and either Railway memory or a render service |
| New risk | First script-running frame in the app | Public pages on the open web (phishing, blocklists, takedowns) |
| Growth pull | Invites bring people in through sign-in | Public links and social pictures travel on their own |

The notes disagree on what to ship first. The security and prompting research favors the built-in blocks lane as the default (nothing model-written runs, about 10 times cheaper by estimate). The landscape survey shows every open-model product shipping the HTML page first. Call: HTML page first, because that is the Claude-style experience asked for, and the shell plus server-filled numbers already buys most of the blocks lane's honesty. Blocks stay a switch.

## Decisions only you can make

1. **Lean or ambitious.** Recommendation: lean now, with all 16 switches wired.
2. **Public links: at launch or later.** They need a second domain (about one domain fee a year) and bring real abuse risk. Recommendation: buy the domain now, keep the switch off until the banner, Report link and kill switch exist.
3. **Which model writes pages.** DeepSeek Flash (cheapest, same as chat), a same-price alternative (Muse Ember 1.1 scores higher on design, GPT-6 Luna is already the drafter in code), or a premium option at about 12 cents a page on Claude Sonnet 5.5 (estimate). Recommendation: decide after one approved test, not before.
4. **Approve the first paid test.** Nothing has been measured. Proposed scope once the harness exists: about 30 pages across the five families on two models, roughly under $1 at list prices (an estimate, not a measured spend). It will be reported as "not run" until you say yes.
5. **Who gets it and how many.** Every user or paid only, and the daily cap. Recommendation: beta list first, then everyone with a modest daily cap, since 1,000 pages cost about $4 to $15.
6. **One-click PDF and pictures.** Skip at launch (browser Print is free), run a browser on Railway (memory cost), or use Cloudflare (cheap, but a third party sees user content). Recommendation: skip at launch.
7. **What users call it.** "Artifacts" is Claude's word. Code will say "page" either way.
