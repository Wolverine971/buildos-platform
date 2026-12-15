<!-- apps/web/src/lib/components/project/ProjectTeamSection.svelte -->
<!--
	The overview's Team section (people first, tasks second).

	On a shared project: who is on it and when they last opened it, the agents each
	person connected to BuildOS and what those agents did or looked at here, a grouped
	feed of recent changes, the latest comments with unread dots, what changed since
	you last looked, and a box to post an update to the team (teammates get notified).
	On a solo project: one quiet "Invite someone" line, for people who can invite.

	The whole section starts as one row (faces, head count, what changed since you looked), so
	a first-time person isn't met by every agent's edit count. Opening it is remembered.
	On phones it opens to one line per person; a person opens to show their agents, and
	Recent activity and Comments each open on their own. On wider screens it opens to the
	people beside the feed.

	Data: GET /api/onto/projects/[id]/team (which also records this visit).
-->
<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { resolve } from '$app/paths';
	import { onFirstSeen } from '$lib/attachments/on-first-seen';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import Button from '$lib/components/ui/Button.svelte';
	import { ChevronDown, MessageSquare, RefreshCw, UserPlus, Users } from '$lib/icons/lucide';
	import { formatRelativeTime } from '$lib/utils/date-utils';
	import { onReturnAfterAway } from '$lib/utils/return-refresh';
	import type {
		ProjectTeamActivity,
		ProjectTeamComment,
		ProjectTeamMember,
		ProjectTeamPayload,
		ProjectTeamSince
	} from '$lib/types/project-team';

	interface Props {
		projectId: string;
		canPost: boolean;
		canInvite: boolean;
		onInvite: () => void;
		onOpenEntity: (entityType: string, entityId: string) => void;
		onSeeAllActivity: () => void;
		/** On Overview the page's Share button lives here, beside the people it is about. */
		onShare?: () => void;
		shareLabel?: string;
	}

	let {
		projectId,
		canPost,
		canInvite,
		onInvite,
		onOpenEntity,
		onSeeAllActivity,
		onShare,
		shareLabel = 'Share'
	}: Props = $props();

	const TYPE_WORDS: Record<string, [string, string]> = {
		task: ['task', 'tasks'],
		document: ['doc', 'docs'],
		note: ['note', 'notes'],
		goal: ['goal', 'goals'],
		plan: ['plan', 'plans'],
		milestone: ['milestone', 'milestones'],
		risk: ['risk', 'risks'],
		event: ['event', 'events'],
		project: ['project details', 'project details'],
		requirement: ['requirement', 'requirements'],
		source: ['source', 'sources']
	};
	/** Lines in the everyone view; a picked person shows all of theirs that loaded. */
	const EVERYONE_LINES = 8;
	const COMMENTS_SHOWN = 5;
	const VERB_WORDS = {
		created: 'added',
		updated: 'updated',
		deleted: 'deleted',
		archived: 'archived',
		restored: 'restored'
	} as const;
	const ROLE_WORDS: Record<string, string> = {
		owner: 'Owner',
		editor: 'Editor',
		viewer: 'Viewer'
	};

	/** `hidden`: the viewer isn't a member (or the project is gone), so there is no team to show. */
	let status = $state<'loading' | 'ready' | 'error' | 'hidden'>('loading');
	let team = $state.raw<ProjectTeamPayload | null>(null);
	let draft = $state('');
	let posting = $state(false);
	let postError = $state<string | null>(null);
	/** Whose activity the feed shows; null is everyone, merged. */
	let selectedActorId = $state<string | null>(null);
	let feedPanel = $state<HTMLElement | null>(null);
	let loadToken = 0;

	/** Both layouts start as one row. Opened, phones stack and wider screens go two-panel. */
	const phone = new MediaQuery('max-width: 639px', false);
	const OPEN_KEY = 'buildos:project-team-open';
	/** The one-row summary is open. Remembered across projects. */
	let teamOpen = $state(false);
	/** Phone layout: whose agents are showing under their row. */
	let openPersonId = $state<string | null>(null);
	let activityOpen = $state(false);
	let commentsOpen = $state(false);

	onMount(() => {
		try {
			teamOpen = localStorage.getItem(OPEN_KEY) === '1';
		} catch {
			// Private mode: start folded.
		}
	});

	function toggleTeam() {
		teamOpen = !teamOpen;
		try {
			localStorage.setItem(OPEN_KEY, teamOpen ? '1' : '0');
		} catch {
			// Not remembered; still works for this visit.
		}
	}

	function showActivityFor(member: ProjectTeamMember) {
		selectedActorId = member.actorId;
		activityOpen = true;
	}

	const selectedMember = $derived(
		team?.members.find((member) => member.actorId === selectedActorId) ?? null
	);
	const visibleActivity = $derived.by(() => {
		if (!team) return [];
		if (selectedMember) {
			return team.activity.filter((line) => line.actorId === selectedMember.actorId);
		}
		return team.activity.filter((line) => !line.quiet).slice(0, EVERYONE_LINES);
	});
	const visibleComments = $derived.by(() => {
		if (!team) return [];
		if (selectedMember) {
			return team.comments
				.filter((comment) => comment.authorActorId === selectedMember.actorId)
				.slice(0, COMMENTS_SHOWN);
		}
		return team.comments.slice(0, COMMENTS_SHOWN);
	});

	function selectMember(actorId: string | null, fromPeopleList = false) {
		selectedActorId = selectedActorId === actorId ? null : actorId;
		// On a phone the feed sits under the people list: bring it into view.
		if (fromPeopleList && feedPanel) {
			const panel = feedPanel;
			void tick().then(() => {
				if (panel.getBoundingClientRect().top > window.innerHeight * 0.6) {
					const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
					panel.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
				}
			});
		}
	}

	/** First name, or the full name when two people share a first name. */
	function chipName(member: ProjectTeamMember): string {
		const first = firstName(member.name);
		const shared = (team?.members ?? []).some(
			(other) => other.actorId !== member.actorId && firstName(other.name) === first
		);
		return shared ? member.name : first;
	}

	function possessive(member: ProjectTeamMember): string {
		return member.isMe ? 'your' : `${firstName(member.name)}'s`;
	}

	async function load(id: string, quiet = false) {
		const token = ++loadToken;
		if (!quiet) {
			status = 'loading';
			// Never show the last project's team while this one loads.
			team = null;
			selectedActorId = null;
		}
		try {
			const response = await fetch(`/api/onto/projects/${id}/team`);
			const body = await response.json().catch(() => null);
			if (token !== loadToken) return;
			if (response.status === 403 || response.status === 404) {
				team = null;
				status = 'hidden';
				return;
			}
			if (!response.ok || !body?.success || !body.data?.team) {
				throw new Error(body?.error ?? 'Failed to load the team');
			}
			team = body.data.team as ProjectTeamPayload;
			if (selectedActorId && !team.members.some((m) => m.actorId === selectedActorId)) {
				selectedActorId = null;
			}
			status = 'ready';
		} catch {
			if (token !== loadToken) return;
			if (!quiet || !team) status = 'error';
		}
	}

	$effect(() => {
		void load(projectId);
	});

	// Agents keep working while you're away: coming back to the tab refreshes quietly.
	$effect(() => {
		const id = projectId;
		return onReturnAfterAway(() => void load(id, true));
	});

	// Team updates live on the overview: one counts as read once it has been on screen.
	// (Comments on tasks and docs are marked read when their thread opens.)
	const markedRead = new Set<string>();

	function markReadOnSight(comment: ProjectTeamComment): (() => void) | null {
		if (!comment.unread || comment.entityType !== 'project') return null;
		return () => {
			if (markedRead.has(comment.id)) return;
			markedRead.add(comment.id);
			void fetch('/api/onto/comments/read', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					project_id: comment.projectId,
					entity_type: 'project',
					entity_id: comment.entityId,
					root_id: comment.rootId,
					last_read_comment_id: comment.id
				})
			}).catch(() => undefined);
		};
	}

	async function postUpdate(event: SubmitEvent) {
		event.preventDefault();
		const body = draft.trim();
		if (!body || posting) return;
		posting = true;
		postError = null;
		try {
			const response = await fetch('/api/onto/comments', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					project_id: projectId,
					entity_type: 'project',
					entity_id: projectId,
					body
				})
			});
			const result = await response.json().catch(() => null);
			if (!response.ok || !result?.success) {
				throw new Error(result?.error ?? 'Could not post the update');
			}
			draft = '';
			await load(projectId, true);
		} catch (error) {
			postError = error instanceof Error ? error.message : 'Could not post the update';
		} finally {
			posting = false;
		}
	}

	function initials(name: string): string {
		const parts = name.trim().split(/\s+/).filter(Boolean);
		const letters = (parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts.at(-1)?.[0] ?? '') : '');
		return letters.toUpperCase() || '?';
	}

	function when(value: string | null): string {
		return value ? formatRelativeTime(value) : '';
	}

	function plural(type: string, count: number): string {
		const words = TYPE_WORDS[type] ?? [type.replace(/_/g, ' '), `${type.replace(/_/g, ' ')}s`];
		return count === 1 ? words[0] : words[1];
	}

	/** "a doc", "an event": the words come from TYPE_WORDS, never from user text. */
	function withArticle(word: string): string {
		return `${'aeiou'.includes(word[0] ?? '') ? 'an' : 'a'} ${word}`;
	}

	function who(line: ProjectTeamActivity): string {
		return team && line.actorId === team.viewerActorId ? 'You' : firstName(line.actorName);
	}

	function firstName(name: string): string {
		return name.trim().split(/\s+/)[0] || name;
	}

	function activityText(line: ProjectTeamActivity): string {
		if (line.verb === 'looked') {
			const owner = who(line) === 'You' ? 'Your' : `${who(line)}'s`;
			const agent = line.agentName ?? 'agent';
			return line.count === 1 && line.titles[0]
				? `${owner} ${agent} looked at ${line.titles[0]}`
				: `${owner} ${agent} looked at ${line.count} things`;
		}
		const verb = VERB_WORDS[line.verb];
		if (line.entityType === 'project') return `${who(line)} ${verb} the project details`;
		if (line.count === 1 && line.titles[0]) {
			return `${who(line)} ${verb} ${plural(line.entityType, 1)} “${line.titles[0]}”`;
		}
		return `${who(line)} ${verb} ${line.count} ${plural(line.entityType, line.count)}`;
	}

	/** Item kinds the workspace can open in place (see resolveEntityOpenAction). */
	const OPENABLE_TYPES = new Set([
		'task',
		'plan',
		'goal',
		'note',
		'document',
		'milestone',
		'risk',
		'event'
	]);

	function canOpen(line: ProjectTeamActivity): boolean {
		return Boolean(
			line.entityId &&
				!line.projectName &&
				line.verb !== 'deleted' &&
				line.verb !== 'archived' &&
				OPENABLE_TYPES.has(line.entityType)
		);
	}

	function sinceText(since: ProjectTeamSince): string | null {
		const parts: string[] = [];
		if (since.joined.length > 0) {
			parts.push(`${since.joined.map(firstName).join(', ')} joined.`);
		}
		const typed = Object.entries(since.byType)
			.filter(([type]) => type !== 'project')
			.sort((a, b) => b[1] - a[1])
			.slice(0, 3)
			.map(([type, count]) => `${count} ${plural(type, count)}`);
		if (typed.length > 0) {
			parts.push(`${typed.join(', ').replace(/, ([^,]*)$/, ' and $1')} changed.`);
		}
		if (since.newComments > 0) {
			parts.push(
				`${since.newComments} new ${since.newComments === 1 ? 'comment' : 'comments'}.`
			);
		}
		return parts.length > 0 ? parts.join(' ') : null;
	}

	function memberStatus(member: ProjectTeamMember): string {
		if (member.hereNow) return 'Here now';
		if (member.lastOpenedAt) return `Opened ${when(member.lastOpenedAt)}`;
		return member.isMe ? 'Opened just now' : 'Not opened yet';
	}

	function memberDetail(member: ProjectTeamMember, windowDays: number): string {
		if (member.ownEdits > 0) {
			return `${member.ownEdits} own ${member.ownEdits === 1 ? 'edit' : 'edits'} in ${windowDays} days`;
		}
		return member.agents.length > 0 ? 'Works through agents' : 'No edits here yet';
	}

	function joinedRecently(member: ProjectTeamMember): boolean {
		if (!member.joinedAt) return false;
		return Date.now() - Date.parse(member.joinedAt) < 7 * 86_400_000;
	}

	const sinceLine = $derived(team?.since ? sinceText(team.since) : null);

	/** The phone row's short "what changed": "Ian joined · 2 tasks changed · 1 new comment". */
	function sinceShort(since: ProjectTeamSince): string | null {
		const parts: string[] = [];
		if (since.joined.length > 0) parts.push(`${since.joined.map(firstName).join(', ')} joined`);
		const changed = Object.entries(since.byType)
			.filter(([type]) => type !== 'project')
			.sort((a, b) => b[1] - a[1])
			.slice(0, 2)
			.map(([type, count]) => `${count} ${plural(type, count)}`);
		if (changed.length > 0) parts.push(`${changed.join(', ')} changed`);
		if (since.newComments > 0) {
			parts.push(
				`${since.newComments} new ${since.newComments === 1 ? 'comment' : 'comments'}`
			);
		}
		return parts.length > 0 ? parts.join(' · ') : null;
	}

	/** Who else was last here: someone here now beats the most recent opener. */
	function othersShort(members: ProjectTeamMember[]): string {
		const others = members.filter((member) => !member.isMe);
		const here = others.find((member) => member.hereNow);
		if (here) return `${firstName(here.name)} is here now`;
		const latest = others
			.filter((member) => member.lastOpenedAt)
			.sort((a, b) => Date.parse(b.lastOpenedAt!) - Date.parse(a.lastOpenedAt!))[0];
		if (latest) return `${firstName(latest.name)} opened ${when(latest.lastOpenedAt)}`;
		return others.length > 0 ? 'No one else has opened it yet' : '';
	}

	/** The phone person row's right-hand time. */
	function memberWhen(member: ProjectTeamMember): string {
		if (member.hereNow) return 'here now';
		if (member.lastOpenedAt) return when(member.lastOpenedAt);
		return member.isMe ? 'now' : 'not opened';
	}

	const sinceShortLine = $derived(team?.since ? sinceShort(team.since) : null);
	const summaryLine = $derived.by(() => {
		if (!team) return '';
		const others = othersShort(team.members);
		const since = sinceShortLine ? `${sinceShortLine} since you looked` : null;
		return [since, others].filter(Boolean).join(' · ');
	});
	/** The wide row's head count: "2 people, 6 agents" (agents that did something here). */
	const headCount = $derived.by(() => {
		if (!team) return '';
		const people = team.members.length;
		const agents = team.members.reduce((sum, member) => sum + member.agents.length, 0);
		const parts = [`${people} ${people === 1 ? 'person' : 'people'}`];
		if (agents > 0) parts.push(`${agents} ${agents === 1 ? 'agent' : 'agents'}`);
		return parts.join(', ');
	});
	const newActivityCount = $derived(team?.activity.filter((line) => line.isNew).length ?? 0);
</script>

{#if status === 'loading' && !team}
	<section class="team-section" aria-busy="true" aria-label="Loading the team" data-tour="team">
		<div class="h-5 w-24 animate-pulse rounded-md bg-muted"></div>
		<div class="mt-3 h-28 animate-pulse rounded-md bg-muted"></div>
	</section>
{:else if status === 'error' && !team}
	<section class="team-section" aria-labelledby="team-title">
		<p class="flex items-center gap-2 text-sm text-muted-foreground">
			<span id="team-title">The team didn't load.</span>
			<button type="button" class="text-link" onclick={() => load(projectId)}>
				<RefreshCw class="h-3.5 w-3.5" aria-hidden="true" />
				Try again
			</button>
			{#if onShare}
				<Button
					variant="outline"
					size="sm"
					icon={UserPlus}
					class="ml-auto"
					onclick={onShare}>{shareLabel}</Button
				>
			{/if}
		</p>
	</section>
{:else if team && !team.shared}
	{#if canInvite}
		<section class="team-solo" aria-label="Team">
			<Users class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
			<span class="text-sm text-muted-foreground">Only you are on this project.</span>
			<button type="button" class="text-link" onclick={onInvite}>
				<UserPlus class="h-3.5 w-3.5" aria-hidden="true" />
				Invite someone
			</button>
		</section>
	{/if}
{:else if team}
	{@const windowDays = team.windowDays}
	{#if phone.current}
		<!-- Phones: one row first, the rest a tap away. -->
		<section class="team-section is-compact" aria-labelledby="team-title">
			<div class="compact-card" data-tour="team">
				{@render teamHead(team, 'team-compact-body')}

				{#if teamOpen}
					<div id="team-compact-body" class="compact-body">
						{#if team.degraded.length > 0}
							<p class="px-3 pt-2 text-xs text-muted-foreground">
								Some activity didn't load. Showing the rest.
							</p>
						{/if}
						<ul aria-label="People and their agents">
							{#each team.members as member (member.actorId)}
								{@const open = openPersonId === member.actorId}
								{@const quiet =
									!member.isMe && !member.lastOpenedAt && !member.hereNow}
								<li class="cm-person" {@attach staggerIn()}>
									<button
										type="button"
										class={['cm-row', open && 'is-open']}
										aria-expanded={open}
										onclick={() =>
											(openPersonId = open ? null : member.actorId)}
									>
										<span class="avatar avatar-md" aria-hidden="true"
											>{initials(member.name)}</span
										>
										<span
											class={[
												'min-w-0 flex-1 truncate text-sm',
												quiet && 'text-muted-foreground'
											]}
										>
											<span class="font-medium">{member.name}</span>
											{#if member.isMe}<span
													class="text-xs text-muted-foreground"
													>(you)</span
												>{/if}
											<span class="text-xs text-muted-foreground"
												>{ROLE_WORDS[member.role] ?? member.role}</span
											>
										</span>
										{#if member.agents.length > 0}
											<span
												class="ai-tag"
												title="{member.agents.length} connected {member
													.agents.length === 1
													? 'agent'
													: 'agents'} used here"
												>AI {member.agents.length}</span
											>
										{/if}
										<span class="cm-when">{memberWhen(member)}</span>
									</button>
									{#if open}
										<div class="cm-detail">
											<p class="text-xs text-muted-foreground">
												{memberStatus(member)} · {memberDetail(
													member,
													windowDays
												)}{joinedRecently(member)
													? ` · joined ${when(member.joinedAt)}`
													: ''}
											</p>
											{@render agentList(member, 'cm-agents')}
											<button
												type="button"
												class="text-link"
												onclick={() => showActivityFor(member)}
											>
												Show only {possessive(member)} activity
											</button>
										</div>
									{/if}
								</li>
							{/each}
						</ul>
						{#if canInvite && !onShare}
							<button type="button" class="text-link mx-3" onclick={onInvite}>
								<UserPlus class="h-3.5 w-3.5" aria-hidden="true" />
								Invite someone
							</button>
						{/if}

						<button
							type="button"
							class="cm-disclosure"
							aria-expanded={activityOpen}
							aria-controls="team-compact-activity"
							onclick={() => (activityOpen = !activityOpen)}
						>
							<span class="font-medium">Recent activity</span>
							<span
								class={newActivityCount > 0
									? 'text-accent'
									: 'text-muted-foreground'}
							>
								{newActivityCount > 0
									? `${newActivityCount} new`
									: visibleActivity.length > 0
										? `${visibleActivity.length} recent`
										: 'none lately'}
							</span>
							<ChevronDown
								class="chevron ml-auto h-4 w-4 text-muted-foreground {activityOpen
									? 'is-open'
									: ''}"
								aria-hidden="true"
							/>
						</button>
						{#if activityOpen}
							<div id="team-compact-activity" class="cm-panel" bind:this={feedPanel}>
								{@render feedBlock(team, windowDays)}
								<button
									type="button"
									class="ink-section-action"
									onclick={onSeeAllActivity}>See all activity</button
								>
							</div>
						{/if}

						<button
							type="button"
							class="cm-disclosure"
							aria-expanded={commentsOpen}
							aria-controls="team-compact-comments"
							onclick={() => (commentsOpen = !commentsOpen)}
						>
							<span class="font-medium">Comments and updates</span>
							{#if team.unreadComments > 0}
								<span class="unread-count">{team.unreadComments} unread</span>
							{:else}
								<span class="text-muted-foreground">
									{team.comments.length > 0
										? `${team.comments.length} recent`
										: 'none yet'}
								</span>
							{/if}
							<ChevronDown
								class="chevron ml-auto h-4 w-4 text-muted-foreground {commentsOpen
									? 'is-open'
									: ''}"
								aria-hidden="true"
							/>
						</button>
						{#if commentsOpen}
							<div id="team-compact-comments" class="cm-panel">
								{@render commentsBlock(team)}
							</div>
						{/if}
					</div>
				{/if}
			</div>
		</section>
	{:else}
		<!-- Wider screens: the same one row first. Opened, the people and the feed sit side by
		     side under it. A first-time person sees who is here, not every agent's edit count. -->
		<section class="team-section" aria-labelledby="team-title">
			<div class="compact-card is-wide" data-tour="team">
				{@render teamHead(team, 'team-wide-body')}
			</div>

			{#if teamOpen}
				<div id="team-wide-body" class="wide-body">
					{#if sinceLine && team.since}
						<p class="since-line" role="status">
							<span class="new-dot" aria-hidden="true"></span>
							<span>
								<span class="font-medium text-foreground"
									>Since you last looked ({when(team.since.at)}{team.since
										.windowLimited
										? `, counting the last ${windowDays} days`
										: ''}):</span
								>
								{sinceLine}
							</span>
						</p>
					{/if}

					{#if team.degraded.length > 0}
						<p class="mb-2 text-xs text-muted-foreground">
							Some activity didn't load. Showing the rest.
						</p>
					{/if}

					<div class="team-grid">
						<div class="panel">
							<h3 class="sr-only">People and their agents</h3>
							<ul class="people">
								{#each team.members as member (member.actorId)}
									<li class="person-block">
										<button
											type="button"
											class={[
												'person',
												selectedActorId === member.actorId && 'is-selected'
											]}
											aria-pressed={selectedActorId === member.actorId}
											onclick={() => selectMember(member.actorId, true)}
										>
											<span class="sr-only">Show activity for</span>
											<span class="avatar" aria-hidden="true"
												>{initials(member.name)}</span
											>
											<span class="block min-w-0">
												<span class="block truncate text-sm font-medium">
													{member.name}
													{#if member.isMe}<span
															class="text-xs font-normal text-muted-foreground"
															>(you)</span
														>{/if}
												</span>
												<span
													class="block truncate text-xs text-muted-foreground"
												>
													{ROLE_WORDS[member.role] ??
														member.role}{joinedRecently(member)
														? ` · joined ${when(member.joinedAt)}`
														: ''}
												</span>
											</span>
											<span class="person-stat">
												<span
													class="block text-xs font-medium text-foreground"
												>
													{memberStatus(member)}
												</span>
												<span class="block text-xs text-muted-foreground">
													{memberDetail(member, windowDays)}
												</span>
											</span>
										</button>
										{@render agentList(member, 'agents')}
									</li>
								{/each}
							</ul>
							<!-- The Team header's Share button does this when the page passes one. -->
							{#if canInvite && !onShare}
								<button type="button" class="text-link mt-1" onclick={onInvite}>
									<UserPlus class="h-3.5 w-3.5" aria-hidden="true" />
									Invite someone
								</button>
							{/if}
						</div>

						<div class="panel" bind:this={feedPanel}>
							<h3 class="sr-only">
								{selectedMember
									? `${possessive(selectedMember)} activity`
									: 'Recent activity'}
							</h3>
							{@render feedBlock(team, windowDays)}
							<div class="comments">
								{@render commentsBlock(team)}
							</div>
						</div>
					</div>
				</div>
			{/if}
		</section>
	{/if}
{/if}

<!-- The one row both layouts start from: faces, head count, what changed, and Share. -->
{#snippet teamHead(t: ProjectTeamPayload, bodyId: string)}
	<div class="compact-head">
		<button
			type="button"
			class="compact-toggle"
			aria-expanded={teamOpen}
			aria-controls={bodyId}
			onclick={toggleTeam}
		>
			<span class="avatar-stack" aria-hidden="true">
				{#each t.members.slice(0, 4) as member (member.actorId)}
					<span class="avatar avatar-sm">{initials(member.name)}</span>
				{/each}
				{#if t.members.length > 4}
					<span class="avatar avatar-sm">+{t.members.length - 4}</span>
				{/if}
			</span>
			<span class="head-text">
				<span class="head-title text-sm font-medium">
					<span id="team-title">Team</span>
					<span class="font-normal text-muted-foreground">
						{#if phone.current}
							· {t.members.length}
							<span class="sr-only"
								>{t.members.length === 1 ? 'person' : 'people'}</span
							>
						{:else}
							· {headCount}
						{/if}
					</span>
				</span>
				{#if summaryLine && (phone.current || !teamOpen)}
					<span class="compact-sub">
						{#if sinceShortLine}<span class="new-dot" aria-hidden="true"
							></span>{/if}{summaryLine}
					</span>
				{/if}
			</span>
			{#if t.unreadComments > 0 && !teamOpen}
				<span class="unread-count"
					>{t.unreadComments}<span class="sr-only">
						unread {t.unreadComments === 1 ? 'comment' : 'comments'}</span
					></span
				>
			{/if}
			<ChevronDown
				class="chevron h-4 w-4 shrink-0 text-muted-foreground {teamOpen ? 'is-open' : ''}"
				aria-hidden="true"
			/>
		</button>
		{#if !phone.current && teamOpen}
			<button type="button" class="ink-section-action head-link" onclick={onSeeAllActivity}
				>See all activity</button
			>
		{/if}
		{#if onShare}
			<button
				type="button"
				class="compact-share"
				aria-label={shareLabel}
				title={shareLabel}
				onclick={onShare}
			>
				<UserPlus class="h-4 w-4" aria-hidden="true" />
				<span class="share-word" aria-hidden="true">{shareLabel}</span>
			</button>
		{/if}
	</div>
{/snippet}

{#snippet agentList(member: ProjectTeamMember, listClass: string)}
	{#if member.agents.length > 0 || member.idleAgentCount > 0}
		<ul class={listClass} aria-label={`${member.name}'s connected agents`}>
			{#each member.agents as agent (agent.key)}
				<li class="agent">
					<span class="ai-tag" aria-hidden="true">AI</span>
					<span class="min-w-0">
						<span class="text-xs font-medium text-foreground">{agent.name}</span>
						<span class="block text-xs text-muted-foreground">
							{#if agent.edits > 0}
								{agent.edits}
								{agent.edits === 1 ? 'edit' : 'edits'}, last
								{when(agent.lastEditAt)}
							{/if}
							{#if agent.edits > 0 && agent.lastLookAt}
								·
							{/if}
							{#if agent.lastLookAt}
								looked {when(agent.lastLookAt)}
							{/if}
						</span>
					</span>
				</li>
			{/each}
			{#if member.idleAgentCount > 0}
				<li class="text-xs text-muted-foreground">
					{member.idleAgentCount} more connected
					{member.idleAgentCount === 1 ? 'agent' : 'agents'}, not used here
				</li>
			{/if}
		</ul>
	{/if}
{/snippet}

{#snippet feedBlock(t: ProjectTeamPayload, windowDays: number)}
	<div class="filter-row" role="group" aria-label="Show activity for">
		<button
			type="button"
			class="filter-chip"
			aria-pressed={selectedActorId === null}
			onclick={() => (selectedActorId = null)}>Everyone</button
		>
		{#each t.members as member (member.actorId)}
			<button
				type="button"
				class="filter-chip"
				aria-pressed={selectedActorId === member.actorId}
				onclick={() => selectMember(member.actorId)}
				>{member.isMe ? 'You' : chipName(member)}</button
			>
		{/each}
	</div>
	{#if visibleActivity.length === 0}
		<p class="py-2 text-sm text-muted-foreground">
			{selectedMember
				? `${selectedMember.isMe ? 'You haven’t' : `${firstName(selectedMember.name)} hasn’t`} changed or looked at anything here in the last ${windowDays} days.`
				: `Nothing changed in the last ${windowDays} days.`}
		</p>
	{:else}
		<ul class="feed">
			{#each visibleActivity as line (line.id)}
				<li {@attach staggerIn()}>
					<span class="feed-dot" aria-hidden="true">{initials(line.actorName)}</span>
					<span class="min-w-0">
						{#snippet lineText()}
							{#if line.isNew}<span class="new-dot" aria-hidden="true"></span><span
									class="sr-only">New:</span
								>{/if}{activityText(
								line
							)}{#if line.agentName && line.verb !== 'looked'}<span class="via"
									>via {line.agentName}</span
								>{/if}
						{/snippet}
						{#if canOpen(line)}
							<button
								type="button"
								class="feed-open"
								onclick={() => onOpenEntity(line.entityType, line.entityId!)}
							>
								<span class="feed-open-text">{@render lineText()}</span>
							</button>
						{:else}
							<span class="block text-sm">{@render lineText()}</span>
						{/if}
						{#if line.count > 1 && line.titles.length > 0}
							<span class="feed-sub"
								>{line.titles.join(', ')}{line.count > line.titles.length
									? ', …'
									: ''}</span
							>
						{/if}
						{#if line.projectName}
							<a
								class="feed-sub feed-project"
								href={resolve('/projects/[id]', { id: line.projectId })}
								>in {line.projectName}</a
							>
						{/if}
					</span>
					<time class="feed-time" datetime={line.at}>{when(line.at)}</time>
				</li>
			{/each}
		</ul>
	{/if}
{/snippet}

{#snippet commentsBlock(t: ProjectTeamPayload)}
	<div class="flex items-center gap-2">
		<MessageSquare class="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
		<h3 class="text-xs font-medium">Comments and updates</h3>
		{#if t.unreadComments > 0}
			<span class="unread-count">{t.unreadComments} unread</span>
		{/if}
	</div>
	{#if visibleComments.length === 0}
		<p class="mt-1 text-xs text-muted-foreground">
			{selectedMember
				? `No comments from ${selectedMember.isMe ? 'you' : firstName(selectedMember.name)} yet.`
				: 'No comments yet.'}
		</p>
	{:else}
		<ul class="mt-1">
			{#each visibleComments as comment (comment.id)}
				{@const opensItem = comment.entityType !== 'project' && !comment.projectName}
				<li
					class="comment"
					{@attach staggerIn()}
					{@attach onFirstSeen(markReadOnSight(comment))}
				>
					{#if comment.unread}<span class="new-dot" aria-hidden="true"></span><span
							class="sr-only">Unread:</span
						>{/if}
					{#snippet commentBody()}
						<span class="text-xs text-muted-foreground">
							<span class="font-medium text-foreground"
								>{t.viewerActorId === comment.authorActorId
									? 'You'
									: firstName(comment.authorName)}</span
							>
							{comment.entityType === 'project'
								? 'posted an update'
								: `on ${comment.entityTitle ? `“${comment.entityTitle}”` : withArticle(plural(comment.entityType, 1))}`}{comment.projectName
								? ` in ${comment.projectName}`
								: ''} · {when(comment.createdAt)}
						</span>
						<span class="comment-text">{comment.body}</span>
					{/snippet}
					{#if opensItem}
						<button
							type="button"
							class="comment-open"
							onclick={() => onOpenEntity(comment.entityType, comment.entityId)}
						>
							{@render commentBody()}
						</button>
					{:else}
						<div class="comment-static">{@render commentBody()}</div>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}

	{#if canPost}
		<form class="compose" onsubmit={postUpdate}>
			<label class="sr-only" for="team-update-input">Post an update to the team</label>
			<input
				id="team-update-input"
				type="text"
				bind:value={draft}
				maxlength={10000}
				placeholder="Post an update to the team…"
				autocomplete="off"
				disabled={posting}
			/>
			<button type="submit" class="post-button" disabled={posting || !draft.trim()}>
				{posting ? 'Posting…' : 'Post'}
			</button>
		</form>
		{#if postError}
			<p class="mt-1 text-xs text-destructive" role="alert">{postError}</p>
		{/if}
	{/if}
{/snippet}

<style>
	/* Team is always the Overview's first section, right under the tab row, so it skips the
	   line every later section draws above itself (the tab row already draws one). */
	.team-section,
	.team-solo {
		min-width: 0;
	}

	.team-section {
		container-type: inline-size;
	}

	/* Phone layout: one card, one row until opened. */
	.compact-card {
		overflow: hidden;
		border: 1px solid hsl(var(--border));
		border-radius: 0.75rem;
		background: hsl(var(--card));
	}

	.compact-head {
		display: flex;
		align-items: stretch;
	}

	.compact-toggle {
		display: flex;
		min-height: 3.5rem;
		min-width: 0;
		flex: 1;
		align-items: center;
		gap: 0.625rem;
		padding: 0.5rem 0.5rem 0.5rem 0.75rem;
		text-align: left;
	}

	.compact-share {
		display: grid;
		width: 2.75rem;
		flex-shrink: 0;
		place-items: center;
		border-left: 1px solid hsl(var(--border));
		color: hsl(var(--foreground));
	}

	.compact-share:hover,
	.compact-toggle:hover {
		background: hsl(var(--muted) / 0.4);
	}

	.compact-toggle:focus-visible,
	.compact-share:focus-visible,
	.cm-row:focus-visible,
	.cm-disclosure:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}

	.avatar-stack {
		display: flex;
		flex-shrink: 0;
	}

	.avatar-sm {
		height: 1.625rem;
		width: 1.625rem;
		font-size: 0.6875rem;
		box-shadow: 0 0 0 2px hsl(var(--card));
	}

	.avatar-sm + .avatar-sm {
		margin-left: -0.5rem;
	}

	.avatar-md {
		height: 1.75rem;
		width: 1.75rem;
		flex-shrink: 0;
		font-size: 0.6875rem;
	}

	.compact-sub {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.75rem;
		color: hsl(var(--muted-foreground));
	}

	.compact-body {
		border-top: 1px solid hsl(var(--border));
	}

	.head-text {
		display: block;
		min-width: 0;
		flex: 1;
	}

	.head-title {
		display: block;
	}

	.share-word {
		display: none;
	}

	/* Wider screens: the row is one line, and Share keeps its word. */
	.is-wide .compact-toggle {
		min-height: 2.75rem;
	}

	.is-wide .head-text {
		display: flex;
		align-items: baseline;
		gap: 0.75rem;
	}

	.is-wide .head-title {
		flex-shrink: 0;
	}

	.is-wide .compact-sub {
		min-width: 0;
	}

	.is-wide .compact-share {
		display: flex;
		width: auto;
		align-items: center;
		gap: 0.375rem;
		padding: 0 0.875rem;
		font-size: 0.875rem;
		font-weight: 500;
	}

	.is-wide .share-word {
		display: inline;
	}

	.head-link {
		align-self: center;
		margin: 0 0.75rem;
		white-space: nowrap;
	}

	.wide-body {
		margin-top: 0.75rem;
	}

	.cm-person + .cm-person,
	.cm-disclosure {
		border-top: 1px solid hsl(var(--border) / 0.6);
	}

	.cm-row {
		display: flex;
		width: 100%;
		min-height: 2.875rem;
		align-items: center;
		gap: 0.625rem;
		padding: 0.375rem 0.75rem;
		text-align: left;
	}

	.cm-row.is-open {
		background: hsl(var(--muted) / 0.5);
	}

	.cm-when {
		min-width: 3.5rem;
		flex-shrink: 0;
		white-space: nowrap;
		text-align: right;
		font-size: 0.75rem;
		color: hsl(var(--muted-foreground));
	}

	.cm-detail {
		display: grid;
		justify-items: start;
		gap: 0.375rem;
		padding: 0.25rem 0.75rem 0.375rem 3.125rem;
	}

	.cm-agents {
		display: grid;
		gap: 0.375rem;
	}

	.cm-disclosure {
		display: flex;
		width: 100%;
		min-height: 2.75rem;
		align-items: center;
		gap: 0.5rem;
		padding: 0 0.75rem;
		font-size: 0.875rem;
		text-align: left;
	}

	.cm-panel {
		padding: 0.25rem 0.75rem 0.75rem;
	}

	.compact-card :global(.chevron) {
		transition: transform var(--motion-pop) var(--ease-out);
	}

	.compact-card :global(.chevron.is-open) {
		transform: rotate(180deg);
	}

	.team-solo {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		padding: 0 0.25rem;
	}

	.since-line {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
		margin-bottom: 0.75rem;
		border: 1px solid hsl(var(--accent) / 0.4);
		border-radius: 0.5rem;
		background: hsl(var(--accent) / 0.06);
		padding: 0.5rem 0.75rem;
		font-size: 0.875rem;
		line-height: 1.5;
		color: hsl(var(--muted-foreground));
	}

	.team-grid {
		display: grid;
		gap: 0.75rem;
		grid-template-columns: minmax(0, 1fr);
	}

	@container (min-width: 44rem) {
		.team-grid {
			grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.3fr);
		}
	}

	.panel {
		min-width: 0;
		border: 1px solid hsl(var(--border));
		border-radius: 0.5rem;
		padding: 0.5rem 0.75rem;
	}

	.person-block + .person-block {
		border-top: 1px solid hsl(var(--border));
	}

	.person {
		display: grid;
		min-height: 44px;
		width: calc(100% + 1rem);
		grid-template-columns: 2rem minmax(0, 1fr) auto;
		align-items: center;
		gap: 0.625rem;
		margin-inline: -0.5rem;
		border-radius: 0.5rem;
		padding: 0.5rem;
		text-align: left;
		transition: background-color var(--motion-hover) var(--ease-out);
	}

	.person:hover {
		background: hsl(var(--muted) / 0.5);
	}

	/* The person whose activity the feed shows. */
	.person.is-selected {
		background: hsl(var(--muted) / 0.8);
		box-shadow: inset 3px 0 0 hsl(var(--accent));
	}

	.person:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: -2px;
	}

	.filter-row {
		display: flex;
		flex-wrap: wrap;
		gap: 0 0.25rem;
		isolation: isolate;
		margin: -0.25rem 0 0.25rem;
		border-bottom: 1px solid hsl(var(--border));
	}

	/* 44px to tap, a smaller pill to see. */
	.filter-chip {
		position: relative;
		display: inline-flex;
		min-height: 44px;
		align-items: center;
		padding: 0 0.75rem;
		font-size: 0.75rem;
		font-weight: 500;
		color: hsl(var(--muted-foreground));
	}

	.filter-chip::before {
		content: '';
		position: absolute;
		inset: 0.5rem 0;
		z-index: -1;
		border: 1px solid hsl(var(--border));
		border-radius: 9999px;
		transition: background-color var(--motion-hover) var(--ease-out);
	}

	.filter-chip:hover {
		color: hsl(var(--foreground));
	}

	.filter-chip[aria-pressed='true'] {
		color: hsl(var(--background));
	}

	.filter-chip[aria-pressed='true']::before {
		border-color: hsl(var(--foreground));
		background: hsl(var(--foreground));
	}

	.filter-chip:focus-visible {
		outline: none;
	}

	.filter-chip:focus-visible::before {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
	}

	.avatar,
	.feed-dot {
		display: grid;
		place-items: center;
		border-radius: 9999px;
		background: hsl(var(--muted));
		font-weight: 600;
		color: hsl(var(--foreground));
	}

	.avatar {
		height: 2rem;
		width: 2rem;
		font-size: 0.75rem;
	}

	.person-stat {
		display: block;
		text-align: right;
		white-space: nowrap;
	}

	/* Narrow phones: the status drops under the name so the name keeps its room. */
	@container (max-width: 26rem) {
		.person {
			grid-template-columns: 2rem minmax(0, 1fr);
		}

		.person-stat {
			grid-column: 2;
			text-align: left;
			white-space: normal;
		}
	}

	.agents {
		display: grid;
		gap: 0.375rem;
		margin: 0 0 0.5rem 2.625rem;
		border-left: 2px solid hsl(var(--border));
		padding: 0.125rem 0 0.125rem 0.625rem;
	}

	.agent {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		align-items: start;
		gap: 0.5rem;
	}

	.ai-tag {
		margin-top: 0.0625rem;
		border: 1px solid hsl(var(--border-strong));
		border-radius: 4px;
		padding: 0 0.25rem;
		font-size: 0.6875rem;
		font-weight: 700;
		line-height: 1rem;
		color: hsl(var(--muted-foreground));
	}

	.feed > li {
		display: grid;
		grid-template-columns: 1.375rem minmax(0, 1fr) auto;
		align-items: start;
		gap: 0.5rem;
		padding: 0.4375rem 0;
	}

	.feed > li + li {
		border-top: 1px solid hsl(var(--border));
	}

	.feed-dot {
		height: 1.375rem;
		width: 1.375rem;
		margin-top: 0.0625rem;
		font-size: 0.6875rem;
		letter-spacing: -0.02em;
	}

	.feed-open {
		display: block;
		min-height: 2.75rem;
		width: 100%;
		margin-block: -0.6875rem;
		border-radius: 0.5rem;
		text-align: left;
		font-size: 0.875rem;
	}

	.feed-open:hover .feed-open-text {
		text-decoration-color: currentColor;
	}

	.feed-open-text {
		text-decoration: underline;
		text-decoration-color: hsl(var(--border-strong));
		text-underline-offset: 3px;
	}

	.feed-sub {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.75rem;
		color: hsl(var(--muted-foreground));
	}

	.feed-project:hover {
		color: hsl(var(--foreground));
		text-decoration: underline;
	}

	.feed-time {
		white-space: nowrap;
		font-size: 0.75rem;
		color: hsl(var(--muted-foreground));
	}

	.via {
		margin-left: 0.25rem;
		white-space: nowrap;
		border: 1px solid hsl(var(--border));
		border-radius: 4px;
		padding: 0 0.25rem;
		font-size: 0.6875rem;
		color: hsl(var(--muted-foreground));
	}

	.new-dot {
		display: inline-block;
		height: 0.4375rem;
		width: 0.4375rem;
		flex-shrink: 0;
		margin-right: 0.375rem;
		border-radius: 9999px;
		background: hsl(var(--accent));
		vertical-align: middle;
	}

	.comments {
		margin-top: 0.5rem;
		border-top: 1px solid hsl(var(--border));
		padding-top: 0.625rem;
	}

	.unread-count {
		border-radius: 9999px;
		background: hsl(var(--accent) / 0.12);
		padding: 0 0.4375rem;
		font-size: 0.6875rem;
		font-weight: 600;
		color: hsl(var(--accent));
	}

	.comment {
		display: flex;
		align-items: baseline;
		padding: 0.25rem 0;
	}

	.comment-open,
	.comment-static {
		display: block;
		min-width: 0;
		flex: 1;
		border-radius: 0.5rem;
		padding: 0.25rem 0.5rem;
		text-align: left;
	}

	.comment-open:hover {
		background: hsl(var(--muted) / 0.5);
	}

	.comment-text {
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
		overflow-wrap: anywhere;
		font-size: 0.875rem;
		color: hsl(var(--foreground));
	}

	.compose {
		display: flex;
		gap: 0.5rem;
		margin-top: 0.5rem;
	}

	.compose input {
		min-height: 44px;
		min-width: 0;
		flex: 1;
		border: 1px solid hsl(var(--border-strong));
		border-radius: 0.5rem;
		background: hsl(var(--background));
		padding: 0 0.75rem;
		font-size: 1rem;
		color: hsl(var(--foreground));
	}

	@media (min-width: 640px) {
		.compose input {
			font-size: 0.875rem;
		}
	}

	.post-button {
		min-height: 44px;
		border-radius: 0.5rem;
		background: hsl(var(--foreground));
		padding: 0 1rem;
		font-size: 0.875rem;
		font-weight: 600;
		color: hsl(var(--background));
	}

	.post-button:disabled {
		opacity: 0.5;
	}

	.text-link {
		display: inline-flex;
		min-height: 44px;
		align-items: center;
		gap: 0.375rem;
		border-radius: 0.5rem;
		padding: 0 0.25rem;
		font-size: 0.75rem;
		font-weight: 500;
		color: hsl(var(--foreground));
		text-decoration: underline;
		text-decoration-color: hsl(var(--border-strong));
		text-underline-offset: 3px;
	}

	.text-link:hover {
		text-decoration-color: currentColor;
	}

	.compose input:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 0;
	}
</style>
