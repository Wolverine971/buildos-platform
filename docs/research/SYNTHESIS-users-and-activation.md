<!-- docs/research/SYNTHESIS-users-and-activation.md -->

# Synthesis: Who our users are and where activation breaks

**As of:** 2026-11-30 · **Covers:** user, funnel, ADHD-wedge and community research from May–Oct 2026.
Numbers are from production reads on 2026-10-04 and 2026-10-17 unless noted. Originals are linked at the bottom.

## The one-line version

Day one works. Nobody comes back. That's the whole funnel problem, and it was still true at the last read (10-17).

## What we learned

**Who signed up**

- 124 real users ever (127 in the DB, minus DJ and 2 test/admin accounts).
- Two waves:
    - **Jul–Aug 2025 ad and waitlist wave: 45 signups, 36% of everyone ever.**
    - After that, a flat trickle of 2–8 a month (52 in 2026 through Oct 17).
- **Waitlist (81 rows):**
    - Self-described as founders or solopreneurs (33), developers or PMs (11), creatives (8).
    - Top stated pain: focus and follow-through (22). Then tool sprawl (16), prioritization (16), too many ideas (11).
    - Why they were interested: "organize ideas / second brain" (37), building or launching a business (16), ADHD (8).
- **The ad wave was only weakly ADHD.** Only 9 of 81 mentioned ADHD or executive function, and only 4 cited the ad.
- **What people actually built in 2026** (22 real projects, 19 users): software builds 8, small-business or client ops 4, school or research 3, personal 3, book 1. Writers and YouTubers barely showed up.

**Where it breaks**

- **Day one is fine.**
    - Median time to first project is about 2.5 min.
    - Every chat message got a reply, in 5 s to about 1 min 45 s.
    - Half of recent signups made a project.
- **Half never type anything.** 6 of 14 recent signups never sent a message.
- **Return is the cliff.**
    - Last 12 weeks to 10-04: 14 signups, **0 did anything on a later day**.
    - All time: median 1 active day. 86 of 124 had exactly one.
    - Only **11 of 124 (9%)** ever reached 3+ active days across 2+ weeks. That figure is after removing two backfill days.
    - Weekly active non-DJ users: 0–5.
- **Nothing pulled people back:**
    - Welcome emails for days 3, 6 and 9 never fired. The crons lived only in the root `vercel.json`, which Vercel ignores. _Since fixed: the crons are now in `apps/web/vercel.json`._
    - Daily briefs reached almost no one: 2 of 14 recent users. 0 of 17 brief emails to non-DJ users were opened.
    - Background suggestions were almost never used: 2 of 217 applied.
- **Money:** 0 payers ever. 121 of 123 trials expired with no reminder sent.
- **Measurement is broken:**
    - UTM tags on 0 of 127 users.
    - The PostHog funnel keys off `brain_dump_created`, which has been dead since May.
    - Google sign-in from `/auth/login` created accounts silently, with no signup event and no welcome email.

**Wedge research (Oct 2026)**

- **ADHD wedge: mostly a no at app pricing.**
    - The "never used ChatGPT" ADHD pool is about 6.5M and shrinks ~19% a year.
    - Meta can't target health conditions.
    - Meta CPI ($2–6) runs 3–13× over what a ~$47 12-month LTV allows.
    - The pitch is already taken: Saner.ai ($8–16, proactive morning plan), Tiimo ($8, 50k payers), Shimmer, Motion.
    - What survives is the _moment_ ADHD users describe: "I hope the system comes to me instead of me opening it." Charged at program pricing ($49–99), not app pricing.
- **Community front door: the demand number was fake.**
    - The beta form pre-checked "community" and "founder calls", so "73 of 81 want community" means nothing.
    - In their own words, people asked for accountability, feedback on shipped work, and to test the product.
    - Across 30 community case studies:
        - Fixed weekly rituals retain. Open hangouts die.
        - Pods of 4–6 same-stage people work best.
        - A weekly written report to a specific person is the best-supported mechanic.
        - Founder-dependent communities die (Buildspace, Write of Passage).
        - None grew on cold ads.
- **First 60 seconds (May 2026 brainstorm):** one input box, a scaffolded project in a minute, ask at most one question. This mostly shipped through chat. It was never the bottleneck.

## Still true vs outdated

| Claim                                                   | Status                                                                                                   |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Day one works; return is the cliff                      | **Still true** at last read (10-17). Re-query before quoting.                                            |
| 9% "stick" ceiling, 0 payers                            | **Still true** at 10-17.                                                                                 |
| Welcome sequence never sent                             | **Fixed since** (crons now in `apps/web/vercel.json`). Check sends before claiming impact.               |
| "73/81 want community"                                  | **Wrong.** Pre-checked boxes. Never quote it.                                                            |
| "72 got the July reactivation email, 0 opened"          | **Wrong.** The email was never sent. The ~77 waitlist people are uncontacted.                            |
| "ADHD ads were our only working channel"                | **Overstated.** The wave was weakly ADHD and churned to the same 9% ceiling.                             |
| Pitch-deck traction (83 signups, $3 CAC, 77% retention) | **Dated and unreliable.** Don't reuse. See the business synthesis.                                       |
| Faker recruitment needs an MCP server first             | **Dated.** The remote MCP connector exists. The strategy doc stays live as the creator-outreach tracker. |

## What it means for BuildOS now

- **The limit is a missing recurring moment and no customer in the loop.** It isn't acquisition, the model or the onboarding UI. Four reviews since April reached this same conclusion.
- **The best evidence fits the 11-29 direction** (coordination, owned commitments):
    - The real users are builders and operators with client or business work.
    - Their top stated pain is follow-through.
    - What people respond to is being chased ("comes to me"), not more structure.
- **Fix measurement before the next acquisition push.** Add UTMs, a `project + returned on a later day` activation event, and track silent Google signups. Otherwise the next test can't be read.
- **The ~77 uncontacted waitlist people are the cheapest conversation available.** Nobody has emailed them.

## Open questions

- Has anything moved day-2 return since 10-17 (the welcome-email fix, the AI inbox, mobile)?
- Will people act on a nudge at all? Our record is 0 brief opens and 2 of 217 suggestions applied.
- Is there a repeat user inside the small-business or coordination segment yet? There's no independent signal.
- What does a coordination customer see on Monday morning? This is DJ's open question from 11-29.

## Overlap with marketing docs

`docs/archive/docs/marketing/user-segments/users-adhd.md` repeats ADHD messaging that the wedge research undercuts.
`docs/marketing/segments/persona-writer.md` and `persona-youtube-creator.md` describe segments that barely appear in real usage. That's for the marketing cleanup to reconcile.

## Sources

- [Activation funnel refresh, 2026-10-04](../archive/docs/research/activation-funnel-2026-10-04.md)
- [Funnel data snapshot, 2026-10-17](../archive/docs/research/limiting-factor-2026-10-17/funnel-data.json)
- [ADHD wedge stress test, 2026-10-17](../archive/docs/research/limiting-factor-2026-10-17/research-adhd-wedge.md)
- [Project communities research, 2026-10-17](../archive/docs/research/limiting-factor-2026-10-17/research-project-communities.md)
- [First 60 seconds design, 2026-05-21](../archive/docs/brainstorms/2026-05-21-first-60-seconds-design.md)
- [Enneagram assistant idea (considered, not pursued)](../archive/docs/business/strategy/ENNEAGRAM_AI_ASSISTANT_ANALYSIS.md)
- Live: [Faker recruitment strategy](../brainstorms/2026-05-21-faker-recruitment-strategy.md) (still the creator-outreach tracker)
