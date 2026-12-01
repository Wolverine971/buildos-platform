<!-- docs/marketing/distribution/workstreams/WS09-anti-feed-cluster.md -->

---

id: WS09
title: Anti-Feed Content Cluster
wave_span: 2-3 + recurring
status: in-progress
owner: DJ
related_tasks: [T34, T35, T36, T37, T38, T39, T40, T41, T42, T43, T44, T45]
cross_workstreams: [WS02, WS03, WS04, WS05]
last_updated: 2026-07-01

---

# WS09 — Anti-Feed Content Cluster

> [← Index](../README.md) · [Conventions](../CONVENTIONS.md) · [Topic Map](../../strategy/anti-feed-content-topic-map.md) · [Strategy §Part 5](../../../../buildos-strat.md#part-5-content-strategy-one-deep-piece-per-quarter) · [Task List](../../../../buildos-strat-tasks.md)

## One-line goal

Own the "anti-feed / interest media / thinking environment" niche by publishing a compounding 10-post content cluster over ~3 months that coins, repeats, and cross-links a specific vocabulary — so BuildOS becomes the first Google and LLM citation for the category no one has named yet.

## Why this is a work stream

WS04 (Flagship Content) is one deep piece per quarter. That cadence is right for the 2,500–4,000-word flagship, but it leaves a gap: the **cluster-level language-ownership play**. Per the [anti-feed topic map](../../strategy/anti-feed-content-topic-map.md), owning a niche requires ~5–10 pieces using the same terms consistently, linked to each other, indexed by Google, and cited back by one or two other voices. That's a separate operating mode — 7-to-10-day cadence, shorter pieces, tight vocabulary discipline, cross-linking by design.

This work stream operationalizes the topic map. WS04 remains the home of the big quarterly piece; WS09 is the home of the cluster around it.

## Status dashboard

| Task | Title                                                                             | Type | Wave        | Effort      | Status              | Spec                                                                                                                                                                                                                                                                                                                                    |
| ---- | --------------------------------------------------------------------------------- | ---- | ----------- | ----------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T34  | Blog 1 — "Social Media Is Dead. What You're Using Is Interest Media." (manifesto) | W    | 2           | 1 d         | ✅ 2026-04-17       | [social-media-is-dead-interest-media.md](../../../../apps/web/src/content/blogs/philosophy/social-media-is-dead-interest-media.md)                                                                                                                                                                                                      |
| T35  | Blog 2 — "You Stopped Choosing What You Think About" (felt experience)            | W    | 2           | 1 d         | ✅ 2026-04-27       | [you-stopped-choosing-what-you-think-about.md](../../../../apps/web/src/content/blogs/philosophy/you-stopped-choosing-what-you-think-about.md) · [kit](https://github.com/Wolverine971/buildos-platform/blob/f46e9090c774/docs/archive/marketing/social-media/publish-kits/2026-04-27-you-stopped-choosing-what-you-think-about-kit.md) |
| T36  | Blog 3 — "What a Thinking Environment Actually Is" (product principle)            | W    | 2           | 1 d         | ⚠️ live, unverified | [what-a-thinking-environment-actually-is.md](../../../../apps/web/src/content/blogs/philosophy/what-a-thinking-environment-actually-is.md) published 2026-04-18 but never tracked here — verify against spec (cross-links, JSON-LD, WS04 T15 reconciliation) then flip to ✅                                                            |
| T37  | Blog 4 — "The Three-Minute Morning That Fixes Your Day" (practical)               | W    | 2           | 1 d         | ⚪                  | Topic map Cluster 3                                                                                                                                                                                                                                                                                                                     |
| T38  | Blog 5 — "Why Most Productivity Tools Are Feeds in Disguise" (competitive)        | W    | 2           | 1 d         | ⚪                  | Topic map Cluster 3 / 7                                                                                                                                                                                                                                                                                                                 |
| T39  | Blog 6 — "The Quiet Half of the Internet" (cultural)                              | W    | 3           | 1 d         | ⚪                  | Topic map Cluster 4                                                                                                                                                                                                                                                                                                                     |
| T40  | Blog 7 — "Why AI Will Collapse the Clipping Economy by 2028" (forecast)           | W    | 3           | 1 d         | ⚪                  | Topic map Cluster 6                                                                                                                                                                                                                                                                                                                     |
| T41  | Blog 8 — "Authenticity Is the Only Moat Left" (creator/founder)                   | W    | 3           | 1 d         | ⚪                  | Topic map Cluster 5                                                                                                                                                                                                                                                                                                                     |
| T42  | Blog 9 — "The Three Feelings You Don't Have Words For Yet" (vocabulary)           | W    | 3           | 1 d         | ⚪                  | Topic map Cluster 2                                                                                                                                                                                                                                                                                                                     |
| T43  | Blog 10 — "Writing Is Thinking. Scrolling Is Receiving." (philosophy)             | W    | 3           | 1 d         | ⚪                  | Topic map Cluster 4                                                                                                                                                                                                                                                                                                                     |
| T44  | 7–10 day publishing cadence (ongoing)                                             | W    | recurring   | ~1 d / week | 🔁 🔵               | see [RECURRING §Anti-feed cadence](../RECURRING.md#weekly)                                                                                                                                                                                                                                                                              |
| T45  | Receipts library (running scratchpad)                                             | R    | 2 + ongoing | 30 min/wk   | ⚪                  | target path: `docs/marketing/research/anti-feed-receipts-library.md`                                                                                                                                                                                                                                                                    |

Also published in the adjacent wedge (bridges into this cluster, not formally one of T34–T43):

- [`your-morning-without-the-algorithm.md`](../../../../apps/web/src/content/blogs/philosophy/your-morning-without-the-algorithm.md) — first anti-feed-framed post (2026-04-17). Functions as the **cluster opener** and introduces the "chosen input" / "direction of the arrow" language.

## Required reading

Before drafting any post in this stream, load:

- [Anti-feed content topic map](../../strategy/anti-feed-content-topic-map.md) — **canonical source for vocabulary + cluster structure**
- [Brand guide](../../brand/brand-guide-1-pager.md) — voice discipline + terms to avoid
- [Anti-AI show-don't-tell strategy](../../strategy/anti-ai-show-dont-tell-strategy.md) — parent thesis
- [Thinking-environment creator strategy](../../../archive/docs/marketing/strategy/thinking-environment-creator-strategy.md) — creator wedge rationale
- [Guerrilla content doctrine](../../strategy/buildos-guerrilla-content-doctrine.md) — execution playbook
- Published siblings:
    - `apps/web/src/content/blogs/philosophy/anti-ai-assistant-execution-engine.md`
    - `apps/web/src/content/blogs/philosophy/your-morning-without-the-algorithm.md`
    - `apps/web/src/content/blogs/philosophy/social-media-is-dead-interest-media.md`
- YouTube source: `docs/research/youtube-library/transcripts/2026-04-16-exposing-the-new-manufactured-viral-content-economy.md` (Devin Nash origin material)

## Scope

**In scope:**

- The 10 ranked blogs per topic map (T34–T43)
- Publishing cadence (T44, every 7–10 days)
- Cross-linking discipline between posts (every new post links to ≥2 existing cluster posts)
- Vocabulary ownership — use the [terms to own](../../strategy/anti-feed-content-topic-map.md#terms-to-own-language--category) consistently
- Social extraction per post (Twitter thread, LinkedIn post, Instagram carousel) — follow guerrilla doctrine
- The receipts library (T45) as a supporting research scratchpad
- Companion BuildOS public pages for the 3 highest-leverage posts once WS01 T12 ships

**Out of scope:**

- The quarterly flagship deep piece (that's WS04 T15 / T25 / T32). See "Boundary with WS04" below.
- Social media account operations (lives under `docs/marketing/social-media/`)
- Cross-posting mechanics (Medium, Substack) — governed by guerrilla doctrine, not duplicated here
- Newsletter product decision ("The Anti-Feed" / "Your Morning Without the Algorithm") — see open questions

## Boundary with WS04 (Flagship Content)

These two work streams are **complementary, not overlapping**:

|               | WS04 Flagship                                             | WS09 Anti-Feed Cluster                                    |
| ------------- | --------------------------------------------------------- | --------------------------------------------------------- |
| Cadence       | 1 piece / quarter                                         | 1 piece / 7–10 days for ~3 months                         |
| Length        | 2,500–4,000 words                                         | 1,200–2,000 words typical                                 |
| Mode          | Definitive, research-heavy, hard to write                 | Opinionated, vocabulary-ownership, faster                 |
| Role          | Intellectual moat, GEO asset                              | Category-ownership loop, social-extraction engine         |
| Cross-publish | build-os.com + Medium + Substack (canonical build-os.com) | build-os.com primary; selective cross-post                |
| Example       | T15 — "How BuildOS Holds a Complex Project Together"      | T38 — "Why Most Productivity Tools Are Feeds in Disguise" |

**Possible overlap:** T36 ("What a Thinking Environment Actually Is") and WS04 T15 ("thinking-environment framework doc"). Decision rule: if the T15 draft clearly covers the cluster post's territory and is 1.5× its length with original numerical claims, mark T36 as satisfied by T15 and write a shorter summary post that links to T15. Otherwise they're distinct pieces — T15 is the product-narrative flagship, T36 is the category-definition primer.

## Dependency chain within this work stream

```
T34 (done) ──► T35 ──► T36 ──► T37 ──► T38 ──► T39 ──► T40 ──► T41 ──► T42 ──► T43
                                                                                        │
                                                                                        ▼
                                                                                      T44 cadence (wraps all)
T45 (receipts library) ──► ongoing support for any post in T34–T43
```

Order isn't strict after T35 — pivot based on news cycle (if a clip-economy story breaks, jump to T40; if a productivity tool launches something feed-shaped, jump to T38). Keep cross-links intact.

## Cross-workstream dependencies

- **WS02 (GEO):** Every cluster post is an `Article` JSON-LD asset with accurate `dateModified`. T28 monthly remeasure will show whether the vocabulary ("thinking environment," "interest media," "anti-feed") starts appearing in framing drift analysis. **Expect the first meaningful LLM citation delta from this work stream around month 3–4.**
- **WS03 (Reddit):** The cluster produces natural Reddit share material once T10 karma runway clears. Avoid posting cluster pieces in strict subs (r/writing, r/screenwriting) unless rules explicitly permit — use creator-philosophy subs (r/Substack, r/podcasting) or cross-cutting ones (r/productivity, r/selfimprovement) for share plays.
- **WS04 (Flagship):** T15 benefits from 2–3 cluster posts landing first — they build the vocabulary that the flagship compresses. Sequence: land T35 + T36 (or their T15-satisfied equivalent) + T38 before T15 goes public.
- **WS05 (Comparison):** T38 ("Productivity Tools Are Feeds in Disguise") is one notch away from the comparison genre. T17's new creator comparisons should link to T38 and vice versa.

## Output artifacts

| Artifact                   | Location                                                                                                                                                                   |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T34 (shipped)              | [`apps/web/src/content/blogs/philosophy/social-media-is-dead-interest-media.md`](../../../../apps/web/src/content/blogs/philosophy/social-media-is-dead-interest-media.md) |
| T35–T43 blogs              | `apps/web/src/content/blogs/philosophy/{slug}.md` (proposed default path)                                                                                                  |
| T44 cadence tracker        | embedded in [RECURRING](../RECURRING.md#weekly) — no separate file until it breaks cadence 3+ times                                                                        |
| T45 receipts library       | `docs/marketing/research/anti-feed-receipts-library.md` (to create on first capture)                                                                                       |
| Cross-link audit (monthly) | `docs/marketing/measurement/anti-feed-cross-links-YYYY-MM.md` (future)                                                                                                     |

## Task briefs

### T34 — "Social Media Is Dead. What You're Using Is Interest Media." ✅

Shipped 2026-04-17. Defines "interest media" with Devin Nash credit. Anchors the vocabulary for the rest of the cluster. Verify it links to `your-morning-without-the-algorithm.md` as companion.

### T35 — "You Stopped Choosing What You Think About" ✅

**Angle:** Felt-experience opener. Names the feelings (curiosity collapse, feed paranoia, algorithm-shaped thoughts) the reader doesn't yet have words for. **Don't** lead with BuildOS — lead with relief, close with the anti-feed frame.

**Required vocabulary:** "chosen input," "direction of the arrow," "anti-feed." Credit Devin for "interest media" if mentioned.

**Done when:** published, links to T34 + `your-morning-without-the-algorithm.md`, has `Article` JSON-LD with accurate `datePublished`, 3 social extractions drafted.

**Assign to:** DJ for draft (voice-critical); `content-editor` agent for review pass.

**Status (2026-04-27):**

- Draft saved at [`apps/web/src/content/blogs/philosophy/you-stopped-choosing-what-you-think-about.md`](../../../../apps/web/src/content/blogs/philosophy/you-stopped-choosing-what-you-think-about.md) (2,238 words, ~11 min). Owns "chosen input" (13×). Cross-links to T34, morning-without-the-algorithm, anti-ai-assistant-execution-engine.
- Publish kit drafted at [`2026-04-27-you-stopped-choosing-what-you-think-about-kit.md`](https://github.com/Wolverine971/buildos-platform/blob/f46e9090c774/docs/archive/marketing/social-media/publish-kits/2026-04-27-you-stopped-choosing-what-you-think-about-kit.md). All 5 lanes drafted (X 8-tweet thread, LinkedIn, IG carousel, 2 TikTok scripts, 3 Reddit angles).
- WS10 T48 row for T35 → 🔵 / 🔵 (both scripts drafted; not yet recorded).
- Open: blog publish, social posting, recordings.

**Status (2026-07-01):**

- **PUBLISHED** — live at `https://build-os.com/blogs/philosophy/you-stopped-choosing-what-you-think-about` since 2026-04-27 (this dashboard was stale; verified 200, `Article`/`BlogPosting` JSON-LD valid with accurate `datePublished`, all cross-links resolve).
- Content-editor review pass completed 2026-07-01 (verdict: minor edits). Edits applied in-repo: tweet-cadence trim, off-brand "system gets smarter" paragraph rewritten, $666K/2.2B receipt consolidated to first citation, marketing-meta parenthetical cut, "thinking environment" linked to its definition post, relief-first description/excerpt rewrite, draft-notes + audit HTML comments stripped, `lastmod` bumped. Needs commit + deploy.
- Still open: social lanes (X thread, LinkedIn, IG carousel, Reddit angles) from the publish kit; TikTok recordings gated on WS10 account setup.

### T36 — "What a Thinking Environment Actually Is" ⚪

**Decision required before drafting:** reconcile with WS04 T15.

**If T15 is months away:** write this as a shorter primer (1,200–1,800 words) defining the category at the principles level — what it is, what it isn't, how to tell, three patterns.

**If T15 lands first:** write this as a compact companion post (~900 words) that links to T15 as "the long version" and focuses on the category definition for first-time readers.

### T37 — "The Three-Minute Morning That Fixes Your Day" ⚪

**Angle:** Tactical / ranks for "morning routine" adjacencies. Brain-dump-first, not inbox-first. Shows, doesn't tell.

**Required vocabulary:** "chosen input," "anti-feed."

### T38 — "Why Most Productivity Tools Are Feeds in Disguise" ⚪

**Angle:** Competitive positioning. Notion, Linear, Asana, Slack — call out the feed pattern without being mean. High share potential.

**Cross-link rule:** Must link to at least T34 + T36. Becomes the piece that connects WS09 to WS05 (comparisons).

### T39 — "The Quiet Half of the Internet" ⚪

**Angle:** Cultural essay. Discord, Substack, podcasts, IRL. Positions BuildOS alongside them as the "quiet half." Highest backlink potential in the cluster — designed for cites from Substack / newsletter writers.

### T40 — "Why AI Will Collapse the Clipping Economy by 2028" ⚪

**Angle:** Forecast post. Evergreen; ages well; earns backlinks over time. Pull receipts from T45 library.

### T41 — "Authenticity Is the Only Moat Left" ⚪

**Angle:** Creator / founder audience. Bridges anti-AI doctrine. Makes you more citeable inside marketing circles.

### T42 — "The Three Feelings You Don't Have Words For Yet" ⚪

**Angle:** Vocabulary post. Expands the dictionary: feed paranoia, curiosity collapse, algorithm-shaped thoughts. Each section proposes a term and exemplifies it.

### T43 — "Writing Is Thinking. Scrolling Is Receiving." ⚪

**Angle:** Philosophy. Establishes the direction-of-the-arrow metaphor as a standalone shareable idea. Likely the most-quoted piece in the cluster.

### T44 — 7–10 day publishing cadence 🔁 🔵

**Cadence rule:** One post from T35–T43 every 7–10 days. If you miss the 10-day window by >3 days twice in a row, the compounding effect degrades — re-plan.

**Tracking:** add a dated check in RECURRING.md monthly audit. If the last published cluster post is >14 days old at audit time, flag as at-risk.

**Done when:** 10 posts (T34–T43) live, all cross-linked, all with JSON-LD, all with dateModified accurate.

### T45 — Receipts library (running scratchpad) ⚪

**Goal:** A single place to dump evidence for future cluster posts — paid-clipping screenshots, algorithm-behavior papers, Cal Newport / Tristan Harris / Johann Hari quotes, regulatory developments, felt-experience tweets.

**Not a formal doc.** A scratchpad. The test: can you find a receipt for an anti-feed claim in under 60 seconds? If not, library fails.

**Location (create on first capture):** `docs/marketing/research/anti-feed-receipts-library.md`

## Agent assignment notes

- **Drafting (T35–T43):** DJ-personal for first drafts. Voice is the product here — an agent can't coin a term the way a founder needs to. `content-editor` agent appropriate after DJ draft.
- **Research (T45):** delegate freely to `general-purpose` or `best-practices-researcher`. Capture quotes, URLs, dates; DJ selects which receipts to cite.
- **Cross-link audit:** scriptable; can run quarterly via `general-purpose`. Each post should link to ≥2 prior cluster posts and be linked-to by ≥1 later cluster post.
- **JSON-LD validation:** any agent touching a post must validate schema post-merge via Rich Results Test.

## Open questions

1. **"Interest media" vs. "algorithm media" stickiness.** Test both in two posts; measure which gets picked up externally. Decision by T38.
2. **Is there a companion newsletter?** "The Anti-Feed" or "Your Morning Without the Algorithm" — weekly missive, one chosen idea per issue, ~10-15 min read. Could be the cluster's biggest distribution asset. Defer decision until T35–T37 land and we know whether the cadence is sustainable.
3. **Receipts product surface.** Topic map coins "provable thinking" — hints at a future BuildOS feature called "Receipts." Product decision, not a WS09 decision, but flag it to DJ when we have 3+ posts that want to link to such a thing.
4. **T36 ↔ T15 reconciliation.** See Boundary with WS04 above. Decide at latest before T36 drafting starts.
5. **Cluster landing page.** Once 5+ posts exist, consider a `/anti-feed` index page (related to WS07 — site architecture) that curates the cluster with `ItemList` JSON-LD. Not scoped here; raise to WS07 as T46 if it becomes real.

## Change log

- **2026-04-18** — Work stream created. Topic map integrated into the distribution system. T34 marked complete (published 2026-04-17). T35 ready. T44 cadence started 2026-04-17 (T34 = anchor, T35 due by 2026-04-27).
- **2026-07-01** — Dashboard reconciled with production. T35 flipped to ✅ (live since 2026-04-27; dashboard was stale). Content-editor review pass run on T35 and minor edits applied in-repo (see T35 status). T36's post found live since 2026-04-18 but untracked — flagged ⚠️ pending spec verification. Cadence T44 is badly at-risk: last _tracked_ publish 2026-04-27, >60 days. Distribution wave for T35 (X, LinkedIn, IG, Reddit, TikTok recordings) still unposted — kit ready.
