<!--
	Your scheduled jobs, where you work: on a project's Overview (that project's jobs) and on
	the Workspace page (all of them, with their project). Shows nothing until you have one.
	A row opens the job's editor in the AI Inbox (Automations); a run waiting on you opens
	that run. Jobs are made in chat ("every Monday, check example.com and update my notes")
	or in Automations.
-->
<svelte:options runes={true} />

<script lang="ts">
	import { onMount } from 'svelte';
	import { CalendarClock, ShieldCheck, Zap } from '$lib/icons/lucide';
	import { openAgentRunCard } from '$lib/services/agent-run-notification.bridge';
	import {
		describeJobLastRun,
		describeJobNext,
		describeJobSchedule,
		sortJobs,
		type ScheduledJobListRow
	} from '$lib/utils/scheduled-job-text';

	let {
		projectId = null,
		limit = 6
	}: {
		/** One project's jobs; every job (with its project's name) when left out. */
		projectId?: string | null;
		limit?: number;
	} = $props();

	let jobs = $state<ScheduledJobListRow[]>([]);
	let loaded = $state(false);

	const shown = $derived(sortJobs(jobs).slice(0, limit));
	const more = $derived(Math.max(0, jobs.length - shown.length));

	// How often the list reads again while the page is in view: a run finishing or a job
	// changed from chat shows within a minute.
	const REFRESH_MS = 60_000;

	async function load() {
		// Jobs on a timer, and one-time jobs that already ran; plain saved agents with no
		// schedule stay in Automations.
		const params = new URLSearchParams({
			include: 'last_run',
			scheduled_only: 'true',
			limit: '50'
		});
		if (projectId) params.set('project_id', projectId);
		try {
			const response = await fetch(`/api/agent-operatives?${params}`);
			if (!response.ok) return;
			const payload = await response.json();
			jobs = (payload?.data?.operatives ?? []) as ScheduledJobListRow[];
		} catch {
			// The list is a convenience: on a failed read it stays as it was.
		} finally {
			loaded = true;
		}
	}

	onMount(() => {
		void load();
		const refresh = () => {
			if (document.visibilityState === 'visible') void load();
		};
		const timer = window.setInterval(refresh, REFRESH_MS);
		window.addEventListener('buildos:ai-inbox-closed', refresh);
		document.addEventListener('visibilitychange', refresh);
		return () => {
			window.clearInterval(timer);
			window.removeEventListener('buildos:ai-inbox-closed', refresh);
			document.removeEventListener('visibilitychange', refresh);
		};
	});

	function openJob(job: ScheduledJobListRow) {
		window.dispatchEvent(
			new CustomEvent('buildos:open-ai-inbox', {
				detail: { section: 'automations', operativeId: job.id }
			})
		);
	}

	function openAll() {
		window.dispatchEvent(
			new CustomEvent('buildos:open-ai-inbox', { detail: { section: 'automations' } })
		);
	}
</script>

{#if loaded && jobs.length > 0}
	<section class="jobs" aria-labelledby="scheduled-jobs-title-{projectId ?? 'all'}">
		<div class="jobs-head">
			<h2
				id="scheduled-jobs-title-{projectId ?? 'all'}"
				class="micro-label text-muted-foreground"
			>
				Scheduled jobs
			</h2>
			<button type="button" class="text-link min-h-11 px-1 text-xs" onclick={openAll}>
				Manage
			</button>
		</div>
		<ul class="jobs-list">
			{#each shown as job (job.id)}
				{@const result = describeJobLastRun(job)}
				<li class="job-row">
					<button type="button" class="job-main" onclick={() => openJob(job)}>
						<span class="job-icon" class:off={!job.schedule_enabled} aria-hidden="true">
							<CalendarClock class="h-3.5 w-3.5" />
						</span>
						<span class="min-w-0 flex-1">
							<span class="block truncate text-sm font-medium text-foreground">
								{job.label}
							</span>
							<span class="block truncate text-xs text-muted-foreground">
								{describeJobSchedule(job)} · {describeJobNext(job)}
								{#if !projectId && job.project_name}
									· {job.project_name}
								{/if}
							</span>
						</span>
						<span
							class="mode"
							title={job.review_required
								? 'Brings its changes back for your approval'
								: 'Updates the project on its own'}
						>
							{#if job.review_required}
								<ShieldCheck class="h-3 w-3" aria-hidden="true" />
								Asks first
							{:else}
								<Zap class="h-3 w-3" aria-hidden="true" />
								On its own
							{/if}
						</span>
					</button>
					{#if result.text}
						{#if result.tone === 'needs_you' && job.last_run_id}
							<button
								type="button"
								class="result needs-you"
								onclick={() => openAgentRunCard(job.last_run_id!)}
							>
								{result.text}
							</button>
						{:else}
							<span class="result" class:problem={result.tone === 'problem'}>
								{result.text}
							</span>
						{/if}
					{/if}
				</li>
			{/each}
		</ul>
		{#if more > 0}
			<button type="button" class="text-link min-h-11 px-1 text-xs" onclick={openAll}>
				{more} more in Automations
			</button>
		{/if}
	</section>
{/if}

<style>
	.jobs {
		min-width: 0;
		margin-bottom: 1rem;
	}

	.jobs-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		margin-bottom: 0.375rem;
	}

	.jobs-list {
		overflow: hidden;
		border: 1px solid hsl(var(--border));
		border-radius: 0.75rem;
		background: hsl(var(--card));
	}

	.job-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0 0.5rem;
		padding-right: 0.75rem;
	}

	.job-row + .job-row {
		border-top: 1px solid hsl(var(--border));
	}

	.job-main {
		display: flex;
		min-height: 3rem;
		min-width: 0;
		flex: 1 1 16rem;
		align-items: center;
		gap: 0.625rem;
		padding: 0.5rem 0 0.5rem 0.75rem;
		text-align: left;
	}

	.job-main:hover {
		background: hsl(var(--muted) / 0.4);
	}

	.job-main:focus-visible,
	.result.needs-you:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}

	.job-icon {
		display: grid;
		width: 1.5rem;
		height: 1.5rem;
		flex-shrink: 0;
		place-items: center;
		border-radius: 9999px;
		background: hsl(var(--accent) / 0.12);
		color: hsl(var(--accent));
	}

	.job-icon.off {
		background: hsl(var(--muted));
		color: hsl(var(--muted-foreground));
	}

	.mode {
		display: inline-flex;
		flex-shrink: 0;
		align-items: center;
		gap: 0.25rem;
		border: 1px solid hsl(var(--border));
		border-radius: 9999px;
		padding: 0.125rem 0.5rem;
		font-size: 0.6875rem;
		color: hsl(var(--muted-foreground));
	}

	.result {
		font-size: 0.75rem;
		color: hsl(var(--muted-foreground));
		padding: 0 0 0.5rem 2.875rem;
	}

	.result.problem {
		color: hsl(var(--destructive));
	}

	.result.needs-you {
		min-height: 2.75rem;
		border-radius: 0.5rem;
		/* Text lines up with the plain results; the tap area reaches back into the indent. */
		margin-left: 2.375rem;
		padding: 0 0.5rem;
		font-weight: 500;
		color: hsl(var(--accent));
		text-decoration: underline;
		text-underline-offset: 2px;
	}
</style>
