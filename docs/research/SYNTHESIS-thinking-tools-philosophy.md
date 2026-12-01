<!-- docs/research/SYNTHESIS-thinking-tools-philosophy.md -->

# Synthesis: Thinking-tool and agent design philosophy

**As of:** 2026-11-30 · **Covers:** the research library (podcasts, blogs, thinker notes, 6 arXiv paper reviews and design docs, mostly Jan–Apr 2026).
The whole library was written around the brain-dump product. The ideas below are the parts that still hold. Originals are linked at the bottom.

## The one-line version

The thinkers we studied agree on four things: start loose and add structure gradually, keep the
tool specific, show how it works, and the practice matters more than the app. The research
papers add one warning: proactive help must be precise or it becomes noise.

## What we learned

**From the thinkers**

- **Geoffrey Litt (malleable software)**
    - Give software a gentle slope, not a cliff.
    - Spreadsheets win because they let you start informal; avoid "premature formalism."
    - Build tools (a chef's knife), not apps (an avocado slicer).
    - Show how the AI did it: "pop open the hood."
- **Linus Lee (aliveness, super agency)**
    - Aim for super _agency_, not superintelligence. Software as an instrument.
    - The same person needs both GPS mode and map mode, so design the switch between them.
    - Avoid the "generality trap" of an empty chat box. Make the shape of the task specific.
- **Ryo Lu (Cursor)**
    - Unify, don't fragment: he collapsed 5 concepts into 1 and layered options on top.
    - Find the concepts that never change ("it's the to-do list all over again").
    - Prototype in code. Start with slop, then refine with soul.
- **Steph Ango (Obsidian)**
    - Constraints create style.
    - File over app: user data should outlive the product.
    - Keep asking "what can we remove?" Dog-food it.
- **Maggie Appleton**
    - Tools for thought are _practices_, not objects.
    - On Gas Town (Yegge's 20–30 parallel Claude Code agents): when agents write the code, **design and planning become the bottleneck**.
- **Lenny's podcast (Anthropic growth)**
    - Activation is the main AI growth problem.
    - Good friction (asking role and use case) helps.
    - Lead with the outcome, not the prompt. Sharpen one wedge.
- **Compound engineering (Every)**
    - Every PR, bug and review feeds the tooling so the next round is faster.
- **Salvatier**
    - Reality has a surprising amount of detail. Plans hide subtasks, and that's where people get stuck.

**From the papers** (reviewed 2026-02-05; 6 of 35 indexed papers analyzed)

- **Proactive agents (ProAgentBench):**
    - Real behavior data beat synthetic: 74% vs 62%.
    - Knowledge-graph memory added 11.8 points, vs +2.4 for RAG.
    - Split _when_ to help from _how_ to help.
    - **Low precision means alert fatigue: better to miss than to annoy.**
- **State-aware agents:**
    - Reactive agents forget assumptions and restart from scratch.
    - Keep explicit state (hypotheses, expectations) and update it instead of rereading history.
- **Beyond the prompt:**
    - Models handle fewer than 6 variables reliably, about 50% at 6–11, and fail above 11.
    - Stage the work and expand one dimension at a time.
- **LLM plus verification:** the model proposes, code checks, people curate.
- **Textual planning and graph models:** interesting, but not used.

**Design docs from the same period (Feb 2026)**

- **Super-agency vision:** "clarity is the product; a thought partner, not an agent that does stuff."
- **Agentic chat audit:**
    - Counted 76 service files, 11 context types and a 3,694-line modal.
    - Proposed collapsing to 3 scopes (global, project, calendar) plus a focus entity.

## Adopted vs ignored vs contradicted

| Idea                                                                                    | Status in the product                                                                                                          |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Specific task shape over an empty chat box; structured decisions over free-text guesses | **Adopted.** Jev typed decisions, the no-regex rule, tool arguments carry meaning.                                             |
| Explicit persisted state                                                                | **Adopted.** Chat sessions keep domain state.                                                                                  |
| Outcome-first onboarding, "relief not AI"                                               | **Adopted** in marketing.                                                                                                      |
| Tools over apps / file over app                                                         | **Partly.** The MCP connector lets outside agents use BuildOS. No plain-text export story.                                     |
| Planning is the bottleneck                                                              | **Adopted.** Project Review, Complete Project Audit, the goals and commitments direction.                                      |
| Collapse chat to 3 scopes                                                               | **Not finished.** `ChatContextType` still has 8 values.                                                                        |
| Practice library, user-authored tools, gentle-slope customization                       | **Ignored.**                                                                                                                   |
| "Clarity, not action" (super-agency doc)                                                | **Contradicted** by the 11-29 direction: action-oriented, owned commitments, "second brain is a red herring."                  |
| Proactive nudges will be welcomed                                                       | **Contradicted by our data.** 0 brief opens, 2 of 217 suggestions applied, which is exactly ProAgentBench's precision warning. |
| Knowledge graph as best memory                                                          | **Built** (people and orgs graph). No measured benefit yet.                                                                    |
| Brain dump as the center                                                                | **Outdated.** Deprecated Apr 2026.                                                                                             |

## What it means for BuildOS now

- **Precision beats volume for anything proactive.** One right chase ("Phil owes the hotel deposit, due Friday") beats a daily brief of 12 items.
- **Ryo's "find the concept that never changes" points at the commitment:** an owner, a thing owed, a date. It's the to-do list again, with an owner attached.
- **Appleton's bottleneck point backs the SOP idea.** When execution is cheap, the plan (the SOP) is the valuable artifact.
- **Keep the gentle slope.** Coordination can start as a messy note and gain structure later. Don't force a form up front.

## Open questions

- Is any of the remaining 29 indexed papers worth reading for the coordination direction, such as multi-party commitments or reminders that people act on? Probably not before a customer conversation.
- How do we measure proactive precision (nudges acted on ÷ nudges sent) as a product metric?

## Sources

All originals are under [`docs/archive/docs/research-library/`](../archive/docs/research-library/README.md).

- Thinker notes: [Geoffrey Litt](../archive/docs/research-library/insights/insights-geoffrey-litt.md) · [Linus Lee](../archive/docs/research-library/insights/insights-linus-lee.md) · [Ryo Lu](../archive/docs/research-library/insights/insights-ryo-lu.md) · [Steph Ango](../archive/docs/research-library/insights/insights-steph-ango.md) · [Lenny's podcast analysis](../archive/docs/research-library/insights/lennys-podcast.analysis.md)
- Blogs: [Compound engineering](../archive/docs/research-library/blogs/blog-compound-engineering.md) · [Gas Town](../archive/docs/research-library/blogs/blog-gas-town.md) · [Appleton on Gas Town](../archive/docs/research-library/blogs/blog-maggie-appleton-gastown-agents.md) · [Tools for thought](../archive/docs/research-library/blogs/blog-tools-for-thought.md) · [Salvatier](../archive/docs/research-library/blogs/blog-john-salvatier-surprising-detail.md)
- Papers: [Index](../archive/docs/research-library/research/research-index.md) · [Proactive agents](../archive/docs/research-library/research/research-proactive-agents.md) · [State-aware agents](../archive/docs/research-library/research/research-state-aware-agents.md) · [Beyond prompt](../archive/docs/research-library/research/research-beyond-prompt.md) · [Learning](../archive/docs/research-library/research/research-learning.md) · [Textual planning](../archive/docs/research-library/research/research-textual-planning.md) · [Graph](../archive/docs/research-library/research/research-graph.md)
- Design: [Super-agency vision](../archive/docs/research-library/design-super-agency-vision.md) · [Agentic chat audit](../archive/docs/research-library/design-agentic-chat-audit.md) · [Current priorities brainstorm](../archive/docs/research-library/design-current-priorities-brainstorm.md) · [Learning resources](../archive/docs/research-library/design-learning-resources.md)
- Transcripts: [`transcripts/`](../archive/docs/research-library/transcripts/) (also sources for the live [YouTube library](youtube-library/README.md))
