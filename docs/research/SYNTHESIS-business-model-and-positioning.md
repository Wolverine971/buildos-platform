<!-- docs/research/SYNTHESIS-business-model-and-positioning.md -->

# Synthesis: Business model, pricing and positioning history

**As of:** 2026-11-30 · **Covers:** `docs/business/` pitch decks, comms guides, strategy docs and the War Room concept (Oct 2025 – Jul 2026).
The billing docs in `docs/business/sales/` still match the code, so they stay live. Everything else is archived and linked at the bottom.

## The one-line version

We've rewritten the pitch about six times and never turned on billing. The price ($20/mo) is
settled in code. Nobody has paid.

## What we learned

**How the positioning moved**

| When               | Category / tagline                                                                | Target user                                                         |
| ------------------ | --------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Oct 2025 decks     | "AI-first productivity engine: scattered thoughts into organized action"          | ADHD adults first (15M+ US), then knowledge workers                 |
| Oct 2025 B2B guide | "AI-native project intelligence": manage 3× more projects                         | Solopreneurs, consultants, agencies, SMB teams                      |
| Dec 2025           | "Let AI organize your thoughts" / "Creativity Renaissance" manifesto              | LLM power users / "creative rebels"                                 |
| Feb 2026           | "Turn thoughts into shared project context"                                       | Founders, teams                                                     |
| Apr 2026           | Brain dump deprecated                                                             | —                                                                   |
| Jul 2026 spine     | Unload → Context → Clarity → Leverage                                             | AI-hesitant makers (the "bridge" audience)                          |
| Now                | "Thinking environment for people making complex things." Lead with relief, not AI | People making complex things                                        |
| 11-29 direction    | Goals → owned commitments + SOPs ("stops dropping handoffs")                      | Small groups with lots of coordination (the Cadre as customer zero) |

The Oct 2025 B2B / solopreneur edition is the closest ancestor of the 11-29 direction.

**Pricing (checked against code 2026-11-30)**

- **Pro: $20/mo with a 14-day trial, no card.** The pricing page says billing hasn't launched and nothing is charged.
- **Consumption model, built but switched off:**
    - Free until you pass 5 projects or 400 credits, then the account freezes read-only until you pay.
    - Pro includes 2,000 credits a cycle. Power ($50) includes 7,500. 1 credit = 1,000 tokens.
    - Auto-upgrade from Pro to Power is prorated.
    - The numbers live in `packages/shared-types/src/consumption-billing.ts`. Both gates (`PRIVATE_ENABLE_CONSUMPTION_BILLING_GATE` and the auto-upgrade flag) default to off.
- **Dead price ideas:** Team $25/user, "Rebel $20 / Revolutionary $35," a $100 signup fee plus $30/mo, and the 2025 Pro at $15 with an Early Bird at $10.
- **Program pricing ($49–99) was proposed on 10-17** for a follow-through program with a human layer. Estimated LTV is about $1,000 at 6% churn, vs about $47 at app pricing. It hasn't been tried.

**Fundraising and targets (all dated)**

- **Oct 2025 asks:**
    - $2M at about $18M pre (V1), then $1M at $10–14M pre with $30K/mo burn (V2).
    - The Feb 2026 CEO plan aimed at a $5M+ Series A at $25M+.
- **Deck targets:** 500–1,000 payers within 6 months, breakeven at 400 users. Actual payers: 0.
- **Deck traction claims, which need re-verifying or dropping:** 83 signups at $3 CAC, 77% retention, LTV:CAC of 45:1 (up to 500:1 in one guide), 85% gross margin.
  These came from the 2025 Maryland Meta-ads wave. Production data shows that wave churned to a median of 1 active day.

**Strategy spine, Jul 2026**

- **Two layers:**
    - An MRR ladder: billing live by 8/15, first stranger pays by 8/31, $500 MRR by 11/30, $2k MRR by 2/28/27.
    - 10 documented "momentum stories" by 12/31.
- **Standing rules worth keeping:**
    - Pre-decided tripwires: a lab ships the feature, the content fire rate drops below 50%, or a gate is missed twice in a row.
    - "No boxing matches."
    - "Ship the drawer."
    - "Endurance isn't leverage."
- **Its own tripwire has fired.** V0–V2 were all missed, and the plan says that calls for an honest re-plan of price, audience or channel.

**War Room** is an unbuilt Dec 2025 feature concept: AI scenario planning with up to 10 branching
decisions and a readiness score. Its positioning copy contains invented proof ("10,000+ leaders," named
big-company customers). Never reuse it.

## Still true vs outdated

| Claim                                                                      | Status                                                              |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| $20/mo Pro, 14-day trial, billing not live                                 | **True** (pricing page + code).                                     |
| Consumption thresholds (5 projects / 400 credits / 2,000 / 7,500)          | **True in code**, switched off.                                     |
| ADHD-first TAM (15M+), 200M knowledge workers                              | **Outdated** and unverified. Not the current audience.              |
| Deck traction (77% retention, $3 CAC, 45:1 LTV:CAC)                        | **Unreliable.** Contradicted by production.                         |
| Fundraising asks and valuations                                            | **Outdated.**                                                       |
| Strategy spine milestones                                                  | **Missed.** The re-plan tripwire has fired.                         |
| Lulu-style comms techniques (narrative "inevitability," before/after copy) | Technique still usable. The copy itself is brain-dump era.          |
| `master-seed.md` product model (brain dumps, phases, the `projects` table) | **Outdated.** This is the product from before the ontology rebuild. |

## What it means for BuildOS now

- **The money door is still closed.** Any next test should be able to charge someone: billing live, or a manual invoice for a program.
- **App pricing vs program pricing is the real pricing fork,** not $15 vs $20.
  The coordination direction ("done work" for a small group) points toward program or service pricing.
- **Don't recycle deck numbers.** If an investor or partner deck is needed, rebuild it from a fresh production read.

## Open questions

- Turn on the consumption gate and Stripe now, or sell one manual program or service first?
- What would a coordination customer pay per group per month, and who signs?
- Does the "momentum stories" layer survive the pivot, as proof content from real groups?

## Live docs (not archived)

- [Consumption pricing migration plan](../business/sales/consumption-pricing-migration-plan.md): canonical tier numbers; matches code.
- [Consumption pricing support runbook](../business/sales/consumption-pricing-support-runbook.md): manual unfreeze and billing ops; matches code (dormant until the flags flip).
- [Frozen-route audit](../business/sales/consumption-pricing-endpoint-audit.md): cited as source of truth by the brain-dump deprecation ADR. The route count has drifted.

## Sources

- Pitch: [Comprehensive deck 2025](../archive/docs/business/PITCH_DECK_COMPREHENSIVE_2025.md) · [Original deck](../archive/docs/business/pitch-deck-original.md) · [Renaissance deck rewrite](../archive/docs/business/buildos-pitch-deck-renaissance-rewrite.md) · [Pitch guide](../archive/docs/business/buildos-pitch-guide.md) · [B2B / solopreneur pitch guide](../archive/docs/business/buildos-pitch-guide-b2b-solopreneur.md)
- Comms: [Comms guide (Lulu talk notes)](../archive/docs/business/comms-guide.md) · [Lulu-style guide](../archive/docs/business/buildos-comms-guide-lulu-style.md) · [Advanced Lulu](../archive/docs/business/buildos-comms-guide-advanced-lulu.md) · [Renaissance rebellion](../archive/docs/business/buildos-comms-renaissance-rebellion.md) · [Copy examples](../archive/docs/business/buildos-copy-examples-lulu.md)
- Strategy: [Strategy spine 2026](../archive/docs/business/strategy/strategy-spine-2026.md) · [Chocolate Wars chat (spine source)](../archive/docs/business/strategy/chocolate-wars-chat.md) · [Master seed](../archive/docs/business/strategy/master-seed.md) · [Masterplan notes](../archive/docs/business/strategy/masterplan-notes.md) · [CEO training plan](../archive/docs/business/strategy/ceo-training-plan.md) · [Market context](../archive/docs/business/strategy/market-context.md)
- War Room: [Original spec](../archive/docs/business/war-room/war-room-original-spec.md) · [Executive brief](../archive/docs/business/war-room/war-room-executive-brief.md) · [Design doc](../archive/docs/business/war-room/war-room-design-doc.md) · [LLM prompting strategy](../archive/docs/business/war-room/war-room-llm-prompting-strategy.md) · [Positioning](../archive/docs/business/war-room/war-room-positioning.md) · [Learnings](../archive/docs/business/war-room/war-room-learnings.md)
