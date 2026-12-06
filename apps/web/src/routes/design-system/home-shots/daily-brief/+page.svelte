<!-- apps/web/src/routes/design-system/home-shots/daily-brief/+page.svelte -->
<!-- Screenshot harness for the homepage: the real daily brief window (DailyBriefModal) showing a
     made-up morning brief for today (home-sample-week.ts, in the shape the worker writes).
     Fixture data only: no database, no network. -->
<script lang="ts">
	import DailyBriefModal from '$lib/components/briefs/DailyBriefModal.svelte';
	import { notificationPreferencesStore } from '$lib/stores/notificationPreferences';
	import type { DailyBrief } from '$lib/types/daily-brief';
	import { sampleBriefMarkdown } from '$lib/components/landing/home-sample-week';
	import { format } from 'date-fns';

	// Seed the email setting so the window never asks the server for it.
	notificationPreferencesStore.hydrate({
		should_email_daily_brief: true,
		should_sms_daily_brief: false
	});

	// Today, or the capture script's pinned clock. The homepage draws the same brief live.
	const today = new Date();
	const summary = sampleBriefMarkdown(today);

	const brief: DailyBrief = {
		id: 'fixture-brief',
		user_id: 'fixture-user',
		brief_date: format(today, 'yyyy-MM-dd'),
		summary_content: summary,
		generation_status: 'completed',
		generation_completed_at: today.toISOString(),
		priority_actions: [
			'Read beta-reader notes',
			'Pricing page review',
			'Edit episode 14 audio'
		],
		audio_status: 'none'
	};
</script>

<svelte:head>
	<meta name="robots" content="noindex" />
	<title>Homepage shot: daily brief</title>
</svelte:head>

<div class="min-h-screen bg-background"></div>

<DailyBriefModal isOpen={true} {brief} onClose={() => {}} onchat={() => {}} />
