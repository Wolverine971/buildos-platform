<!-- docs/marketing/SYNTHESIS-growth-lessons.md -->

# Synthesis: Growth lessons (audit, lead-gen system, and video research)

**As of:** 2026-11-30 · **Covers:** the April 2026 growth audit and next steps, the lead-gen
operating system and its first campaign, lead-gen system research, and the takeaways in
`growth/research/youtube-transcripts/*-ANALYSIS.md` (Apr–May 2026). Current funnel numbers live in
[SYNTHESIS-users-and-activation](../research/SYNTHESIS-users-and-activation.md); re-query before quoting.

## The one-line version

Fix the return visit before buying attention. Every growth doc since April reaches that conclusion,
and the lead-gen system built in April never ran a campaign to a verdict.

## What we learned

**April 2026 growth audit (point-in-time facts)**

- 94 users, 1 paying, 4 weekly active. 28% finished onboarding; the Jan–Apr cohort was 5%. Median time
  to finish onboarding: 27 days.
- Blended numbers hid the leak: 217 briefs looked healthy, but 2 users made almost all of them.
- 55% email failure rate; 0 trial reminders ever sent; 93 of 94 users in an endless trial.
- 84 approved beta signups, 0 feedback entries. 2 public pages. 0 demos or testimonials.
- 14-day plan: freeze features, two tracks only, record demos only after fixes, no distribution push
  until activation and email fixes are proven.

**Lead-gen operating system (April, still the command contract)**

- Four lead classes: user, audience multiplier, research, proof. Weekly rhythm, 5-layer scorecard.
- Every campaign: one segment, one pain, one proof asset, one CTA, one channel, and a written verdict
  (continue, narrow, pivot, kill).
- While activation is weak, ask for a conversation ("reply and I'll tear down your workflow"), not a signup.
- Escalate from public comments to DM after 2 meaningful touches in 7 days; target people under ~50K followers.
- First campaign (authors, Apr 10–17) never ran; see [SYNTHESIS-outreach](SYNTHESIS-outreach.md).
- The lead database schema was never built; the markdown parts were (`social-media/people/`,
  `social-media/discovery/`, `social-media/comment-log.md`).

**Lessons from the video research that apply to BuildOS**

1. The first session must produce a real project, not an explanation. (Lovable analysis, audit)
2. Track a cohort funnel; blended dashboards lie. A dashboard bug can silently invalidate months of
   experiments. (audit, Albert Cheng)
3. Interview 10 people, paying or recently churned first. Ask "walk me through the last time…",
   capture push, pull, anxiety, and habit. (Ash Maurya series)
4. Define the customer by trigger × outcome × current tool, not persona. ADHD is a trigger. (Ash Maurya)
5. Name the alternative and the villain (Notion, Apple Notes, ChatGPT, "10 unread tabs"). Set up the
   problem before the demo; price against the status quo. (April Dunford, Marty Neumeier)
6. Short hook + demo video converts best; spend at least 30% of content time on packaging. (Paddy Galloway)
7. Founder posts replaced SEO as the organic channel for AI products; influencers beat paid social. (Lovable)
8. Returning lapsed users can equal new users in weekly actives. Design a "back after 14+ days" path. (Albert Cheng)
9. Cold email: depth of personalization drives replies (43% opens / 20% replies vs 6% / 0.9%,
   self-reported). Warm inboxes 21+ days, start at 5 sends a day. (Sam McKenna, Mitchell Keller)
10. Score discovery candidates against hand-labeled examples before scaling; aim for 60–70% hits. (lead-gen plan)
11. Read cancellation feedback raw. At this scale, distrust A/B wins without a holdout. (Jason Cohen)

## Still true vs outdated

| Claim                                             | Status                                                                              |
| ------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Return visit is the leak; fix before distribution | **Still true.** It moved (day one now works) but didn't close.                      |
| "No analytics"                                    | **Outdated.** PostHog live since Jul 2026 (`growth/posthog-analytics-workflow.md`). |
| "Onboarding step 2 is a tutorial"                 | **Outdated.** Onboarding starts with the capture box.                               |
| "0 welcome emails sent"                           | **Changed.** Crons fixed; check sends before claiming impact.                       |
| "Influencer outreach gated on MCP"                | **Outdated.** The remote MCP connector exists.                                      |
| Authors-first campaign order                      | **Outdated.** See personas synthesis.                                               |
| Lessons 1–11                                      | **Still true.**                                                                     |

## What it means now

- Before any campaign: a `project + returned on a later day` activation event and UTMs, or the result
  can't be read.
- Run one campaign to a written verdict before designing the next.
- Talk to people first (beta and waitlist lists); interviews beat more desk research.

## Open questions

- Did any author or YouTuber ever respond? The April campaign has no verdict.
- Was the Sean Ellis "how disappointed" survey ever sent?
- Does capture happen on its own, or must BuildOS teach the habit?
- Does the trial give away too much? What would a first payer say the price is for?

## Sources

Live: [lead-gen-operating-system](growth/lead-gen-operating-system-2026-04-10.md),
[lead-campaigns/README](growth/lead-campaigns/README.md),
[3-phase-warm-outreach-template](growth/3-phase-warm-outreach-template.md),
[posthog-analytics-workflow](growth/posthog-analytics-workflow.md),
[target-influencers/INDEX](growth/target-influencers/INDEX.md),
`growth/research/youtube-transcripts/` (source folder for `docs/research/youtube-library/`; left in place).

Archived:

- [growth-audit-2026-04-09](../archive/docs/marketing/growth/growth-audit-2026-04-09.md),
  [growth-next-steps-2026-04-10](../archive/docs/marketing/growth/growth-next-steps-2026-04-10.md)
- [youtube-transcripts-buildos-insights](../archive/docs/marketing/growth/research/2026-04-27_youtube-transcripts-buildos-insights.md),
  [buildos-lead-gen-system-plan](../archive/docs/marketing/growth/research/buildos-lead-gen-system-plan.md),
  [buildos-creator-discover-spec](../archive/docs/marketing/growth/research/buildos-creator-discover-spec.md),
  [clay-replacement-workflow](../archive/docs/marketing/growth/research/oleg-deduchenko-clay-replacement-workflow-2026-05-07.md)
- [author campaign brief](../archive/docs/marketing/growth/lead-campaigns/2026-04-10_author-workflow-teardown_campaign.md)
