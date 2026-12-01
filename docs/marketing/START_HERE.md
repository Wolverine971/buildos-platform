<!-- docs/marketing/START_HERE.md -->

# Marketing Start Here

The map of what's live in `docs/marketing/`. Last updated 2026-11-30.

**State of play:** marketing has been dormant since about 2026-09-24. No channel has posted since
August, and no campaign or outreach batch was ever sent. Superseded strategy, campaigns, logs, and
research are in `docs/archive/docs/marketing/` (hidden from search); the five synthesis docs below
summarize them and link back.

## Positioning (read first)

- **Constants:** lead with relief, not AI. Core promise: **turn messy thinking into structured work.**
- **Four interchangeable framings.** Pick the one that fits the reader, one per surface:

| Framing                                                        | Best for                                                               |
| -------------------------------------------------------------- | ---------------------------------------------------------------------- |
| A thinking environment for people making complex things        | Essays, blog, About page, founder posts on LinkedIn                    |
| A project workspace you can talk to                            | Cold first contact: homepage hero, bios, spoken intros, demos          |
| An agent surface: a place to work with agents on your projects | Readers already using agents: integrations, MCP docs, AI builders on X |
| A collaborative project environment                            | Teams, clients, sharing, small-business coordination                   |

Full rules: [Brand Guide](brand/brand-guide-1-pager.md#interchangeable-framings).

## Brand and voice

| Doc                                                                                                       | Use it for                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| [Brand Guide 1-Pager](brand/brand-guide-1-pager.md)                                                       | Framings, voice, terms to use and avoid, visual direction                                                                                   |
| [Brand Architecture](brand/BUILDOS_BRAND_ARCHITECTURE.md)                                                 | Message hierarchy and anti-AI posture                                                                                                       |
| [Real Media Policy](brand/BUILDOS_REAL_MEDIA_POLICY.md)                                                   | No synthetic product or founder media. Agents never generate images; they write prompts for DJ                                              |
| [Proof And Presence Doctrine](brand/BUILDOS_PROOF_AND_PRESENCE_DOCTRINE.md)                               | Receipts over vibes, selective posting                                                                                                      |
| [Worldbuilding](brand/worldbuilding/README.md)                                                            | Writer and YouTuber voice maps                                                                                                              |
| [Founder Context](social-media/FOUNDER_CONTEXT.md) · [Deep Context](social-media/FOUNDER_DEEP_CONTEXT.md) | DJ's voice and story (raw interviews sit next to them)                                                                                      |
| Visual identity                                                                                           | `apps/web/docs/technical/components/INKPRINT_DESIGN_SYSTEM.md` and [Inkprint card system](visual-assets/references/inkprint-card-system.md) |

## Strategy

| Doc                                                                           | Use it for                                                                     |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [Marketing Strategy 2026](strategy/buildos-marketing-strategy-2026.md)        | Operating strategy and message order                                           |
| [Project workspace rollout](strategy/project-workspace-rollout-2026-09-10.md) | Approved copy, demo sheet, five-person user test for the workspace framing     |
| [Anti-AI Show-Don't-Tell](strategy/anti-ai-show-dont-tell-strategy.md)        | The "AI is the engine, not the headline" thesis                                |
| [Guerrilla Content Doctrine](strategy/buildos-guerrilla-content-doctrine.md)  | One-person content operating rules                                             |
| [How to Explain BuildOS](strategy/how-to-explain-buildos-2026-05-11.md)       | Spoken talking points                                                          |
| [Welcome Sequence](strategy/buildos-welcome-sequence.md)                      | Lifecycle email copy                                                           |
| [Strategy folder](strategy/README.md)                                         | Everything else in `strategy/` (anti-feed topic map, queued LinkedIn CRM spec) |

## What we learned (synthesis)

| Doc                                                                 | Takeaway                                                                            |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [Personas and segments](SYNTHESIS-personas-and-segments.md)         | Personas targeted ADHD, authors, YouTubers; real signups are builders and operators |
| [Positioning and messaging](SYNTHESIS-positioning-and-messaging.md) | Category line changed ~6 times; promise and relief-first posture never did          |
| [Channels](SYNTHESIS-channels.md)                                   | Shipping, not targeting, was the bottleneck; LinkedIn is the buyer channel          |
| [Outreach and campaigns](SYNTHESIS-outreach.md)                     | Almost nothing was ever sent; beta reactivation is the closest to ready             |
| [Growth lessons](SYNTHESIS-growth-lessons.md)                       | Fix the return visit before buying attention; run one campaign to a verdict         |

Company-level research (users, market, pricing): `docs/research/SYNTHESIS-*.md`.

## Operating folders (used by skills and commands)

| Folder                                                              | What lives there                                                                                              | Used by                                                                      |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [ops/](ops/README.md)                                               | Durable marketing queue and cadence                                                                           | `/marketing` skill                                                           |
| [social-media/](social-media/README.md)                             | Voice quick-refs, engagement targets, profiles, comment log, discovery, publish kits                          | Platform warmup and reply commands, instagram/linkedin/twitter/reddit skills |
| [distribution/](distribution/README.md)                             | Workstreams WS01–WS10 (WS09 anti-feed, WS10 short-form)                                                       | `anti-feed` skill                                                            |
| [anti-feed/blog-context.md](anti-feed/blog-context.md)              | Anti-feed blog brief (dormant since 2026-09)                                                                  | `draft-anti-feed-blog` skill                                                 |
| [growth/](growth/lead-campaigns/README.md)                          | Lead-gen operating system, warm-outreach template, lead-campaign output, PostHog runbook, influencer dossiers | `/lead-campaign`, `legion-lead-strategist`                                   |
| [campaigns/](campaigns/README.md)                                   | Beta reactivation (drafts in `/admin/emails`, unsent), retargeting (built, never run)                         | Admin email import script                                                    |
| [visual-assets/](visual-assets/README.md)                           | Asset plans, HyperFrames lane, content projects                                                               | `/ideate`, `/moodboard`                                                      |
| [outreach/](outreach/cold-email-principles-instantly-2026-06-22.md) | Cold-email principles                                                                                         | `cold-outreach-strategist`                                                   |
| [investors/](investors/README.md)                                   | Investor page strategy (queued work)                                                                          | —                                                                            |
| [segments/](segments/writer-corpus.md)                              | Writer and YouTuber persona deep references                                                                   | —                                                                            |
| `content/`, `measurement/`, `research/`, `proof-content-harness/`   | Founder story draft, LLM citation baseline, anti-feed receipts library, content atoms                         | anti-feed and marketing skills                                               |

## Open decisions for DJ

1. Send beta reactivation Wave 1? (drafts ready; see [outreach synthesis](SYNTHESIS-outreach.md))
2. Restart one channel: LinkedIn from DJ's profile, one receipt post a week, results logged?
3. Which framing leads the homepage once the 11-29 coordination direction lands?
