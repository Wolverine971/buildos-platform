<!-- apps/web/src/routes/design-system/home-shots/daily-brief/+page.svelte -->
<!-- Screenshot harness for the homepage: the real daily brief window (DailyBriefModal) showing a
     made-up morning brief. Fixture data only: no database, no network. The markdown follows the
     shape the worker writes (apps/worker/src/workers/brief/ontologyBriefGenerator.ts,
     generateMainBriefMarkdown): date heading, Executive Brief, day line, Start Here, Calendar,
     Recent Wins, While you were away. -->
<script lang="ts">
	import DailyBriefModal from '$lib/components/briefs/DailyBriefModal.svelte';
	import { notificationPreferencesStore } from '$lib/stores/notificationPreferences';
	import type { DailyBrief } from '$lib/types/daily-brief';

	// Seed the email setting so the window never asks the server for it.
	notificationPreferencesStore.hydrate({
		should_email_daily_brief: true,
		should_sms_daily_brief: false
	});

	const launch = '/projects/spring-launch';
	const novel = '/projects/fading-crown';
	const podcast = '/projects/podcast';

	const summary = `# Dec 2, 2026

## Executive Brief

**Solid day with one deadline that matters.** Start with **Read beta-reader notes**: the invite for Fading Crown goes out Thursday, and these notes decide which chapters go with it.

- ⚠️ **Pricing page review** for [your project] is due at 5 PM, and the launch posts are set for Friday.
- ✅ **Record episode 14** is done, so the Podcast is on track to publish Friday.
- 🔴 **Landing page copy** is waiting on the pricing call. Make it today.

🎯 **Solid workload**: 5 tasks across 3 projects

## Start Here

- **[Read beta-reader notes](${novel}/tasks/1)**
- **[Pricing page review](${launch}/tasks/2)**
- **[Edit episode 14 audio](${podcast}/tasks/3)**

## Calendar

**Today:** 4 items / 1 Google / 3 internal
**Upcoming:** 9 items / 5 Google / 4 internal

### Today
- **[Read beta-reader notes](${novel}/tasks/1)**
  - 9:00 AM-10:30 AM / Internal only / Task block / [Fading Crown](${novel})
- **Weekly sync with Jordan**
  - 11:00 AM-11:45 AM / [Google Calendar](https://calendar.google.com)
- **Edit episode 14 audio**
  - 1:30 PM-3:30 PM / Internal only / [Podcast](${podcast})
- **[Pricing page review](${launch}/tasks/2)**
  - 5:00 PM / Internal only / Task due / [\\[your project\\]](${launch})

## ✅ Recent Wins

**2 tasks completed** in the last 24h:
- ✅ [Record episode 14](${podcast}/tasks/4) · [Podcast](${podcast})
- ✅ [Draft launch email](${launch}/tasks/5) · [\\[your project\\]](${launch})

## While you were away

_What other people and agents changed since your last brief._

### [Fading Crown](${novel})
- **Claude** added 2 tasks: [Chapter 13 continuity check](${novel}/tasks/6), [Questions for beta readers](${novel}/tasks/7)
- **Maya** updated 1 doc: [Chapter 12 edits](${novel}/documents/8)
`;

	const brief: DailyBrief = {
		id: 'fixture-brief',
		user_id: 'fixture-user',
		brief_date: '2026-12-02',
		summary_content: summary,
		generation_status: 'completed',
		generation_completed_at: '2026-12-02T11:02:00Z',
		priority_actions: ['Read beta-reader notes', 'Pricing page review', 'Edit episode 14 audio'],
		audio_status: 'none'
	};
</script>

<svelte:head>
	<meta name="robots" content="noindex" />
	<title>Homepage shot: daily brief</title>
</svelte:head>

<div class="min-h-screen bg-background"></div>

<DailyBriefModal isOpen={true} {brief} onClose={() => {}} onchat={() => {}} />
