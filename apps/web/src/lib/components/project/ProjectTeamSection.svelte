<!-- apps/web/src/lib/components/project/ProjectTeamSection.svelte -->
<!--
	The overview's Team section (people first, tasks second).

	On a shared project: who is on it and when they last opened it, the agents each
	person connected to BuildOS and what those agents did or looked at here, a grouped
	feed of recent changes, the latest comments with unread dots, what changed since
	you last looked, and a box to post an update to the team (teammates get notified).
	On a solo project: one quiet "Invite someone" line, for people who can invite.

	Data: GET /api/onto/projects/[id]/team (which also records this visit).
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { MessageSquare, RefreshCw, UserPlus, Users } from '$lib/icons/lucide';
	import { formatRelativeTime } from '$lib/utils/date-utils';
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
	}

	let { projectId, canPost, canInvite, onInvite, onOpenEntity, onSeeAllActivity }: Props =
		$props();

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
	const VERB_WORDS = { created: 'added', updated: 'updated', deleted: 'deleted' } as const;
	const ROLE_WORDS: Record<string, string> = {
		owner: 'Owner',
		editor: 'Editor',
		viewer: 'Viewer'
	};

	let status = $state<'loading' | 'ready' | 'error'>('loading');
	let team = $state.raw<ProjectTeamPayload | null>(null);
	let draft = $state('');
	let posting = $state(false);
	let postError = $state<string | null>(null);
	let loadToken = 0;

	async function load(id: string, quiet = false) {
		const token = ++loadToken;
		if (!quiet) status = 'loading';
		try {
			const response = await fetch(`/api/onto/projects/${id}/team`);
			const body = await response.json().catch(() => null);
			if (token !== loadToken) return;
			if (!response.ok || !body?.success || !body.data?.team) {
				throw new Error(body?.error ?? 'Failed to load the team');
			}
			team = body.data.team as ProjectTeamPayload;
			status = 'ready';
			markTeamUpdatesRead(id, team.comments);
		} catch {
			if (token !== loadToken) return;
			if (!quiet || !team) status = 'error';
		}
	}

	$effect(() => {
		void load(projectId);
	});

	/** Team updates live on the overview, so seeing them here is reading them. */
	function markTeamUpdatesRead(id: string, comments: ProjectTeamComment[]) {
		const newestByRoot = new Map<string, ProjectTeamComment>();
		for (const comment of comments) {
			if (!comment.unread || comment.entityType !== 'project') continue;
			if (!newestByRoot.has(comment.rootId)) newestByRoot.set(comment.rootId, comment);
		}
		for (const comment of newestByRoot.values()) {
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
		}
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

	function who(line: ProjectTeamActivity): string {
		return team && line.actorId === team.viewerActorId ? 'You' : firstName(line.actorName);
	}

	function firstName(name: string): string {
		return name.trim().split(/\s+/)[0] || name;
	}

	function activityText(line: ProjectTeamActivity): string {
		if (line.verb === 'looked') {
			const owner = who(line) === 'You' ? 'Your' : `${who(line)}'s`;
			return line.count > 1
				? `${owner} agent looked over the project (${line.count} reads)`
				: `${owner} agent looked over the project`;
		}
		const verb = VERB_WORDS[line.verb];
		if (line.entityType === 'project') return `${who(line)} ${verb} the project details`;
		if (line.count === 1 && line.titles[0]) {
			return `${who(line)} ${verb} ${plural(line.entityType, 1)} “${line.titles[0]}”`;
		}
		return `${who(line)} ${verb} ${line.count} ${plural(line.entityType, line.count)}`;
	}

	function canOpen(line: ProjectTeamActivity): boolean {
		return Boolean(
			line.entityId &&
				!line.projectName &&
				line.verb !== 'deleted' &&
				line.entityType !== 'project'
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
		if (member.lastOpenedAt) return `Opened ${when(member.lastOpenedAt)}`;
		return member.isMe ? 'Opened just now' : 'Not opened yet';
	}

	function memberDetail(member: ProjectTeamMember, windowDays: number): string {
		if (member.ownEdits > 0) {
			return `${member.ownEdits} ${member.ownEdits === 1 ? 'edit' : 'edits'} by hand in ${windowDays} days`;
		}
		return member.agents.length > 0 ? 'Works through agents' : 'No edits here yet';
	}

	function joinedRecently(member: ProjectTeamMember): boolean {
		if (!member.joinedAt) return false;
		return Date.now() - Date.parse(member.joinedAt) < 7 * 86_400_000;
	}

	const sinceLine = $derived(team?.since ? sinceText(team.since) : null);
</script>

{#if status === 'loading' && !team}
	<section class="team-section" aria-busy="true" aria-label="Loading the team">
		<div class="h-5 w-24 rounded bg-muted motion-safe:animate-pulse"></div>
		<div class="mt-3 h-28 rounded-lg bg-muted/60 motion-safe:animate-pulse"></div>
	</section>
{:else if status === 'error' && !team}
	<section class="team-section" aria-labelledby="team-title">
		<p class="flex items-center gap-2 text-sm text-muted-foreground">
			<span id="team-title">The team didn't load.</span>
			<button type="button" class="text-link" onclick={() => load(projectId)}>
				<RefreshCw class="h-3.5 w-3.5" aria-hidden="true" />
				Try again
			</button>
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
	<section class="team-section" aria-labelledby="team-title">
		{#if sinceLine && team.since}
			<p class="since-line" role="status">
				<span class="new-dot" aria-hidden="true"></span>
				<span>
					<span class="font-medium text-foreground"
						>Since you last looked ({when(team.since.at)}):</span
					>
					{sinceLine}
				</span>
			</p>
		{/if}

		<header class="team-header">
			<div class="flex min-w-0 items-center gap-2">
				<Users class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
				<h2 id="team-title" class="text-sm font-medium">Team</h2>
				<span class="text-xs text-muted-foreground">
					{team.members.length}
					{team.members.length === 1 ? 'person' : 'people'}
				</span>
			</div>
			<button type="button" class="text-link" onclick={onSeeAllActivity}
				>See all activity</button
			>
		</header>

		{#if team.degraded.length > 0}
			<p class="mb-2 text-xs text-muted-foreground">
				Some activity didn't load. Showing the rest.
			</p>
		{/if}

		<div class="team-grid">
			<div class="panel" aria-label="People and their agents">
				<ul class="people">
					{#each team.members as member (member.actorId)}
						<li class="person-block">
							<div class="person">
								<span class="avatar" aria-hidden="true"
									>{initials(member.name)}</span
								>
								<div class="min-w-0">
									<p class="truncate text-sm font-medium">
										{member.name}
										{#if member.isMe}<span
												class="text-xs font-normal text-muted-foreground"
												>(you)</span
											>{/if}
									</p>
									<p class="truncate text-xs text-muted-foreground">
										{ROLE_WORDS[member.role] ?? member.role}{joinedRecently(
											member
										)
											? ` · joined ${when(member.joinedAt)}`
											: ''}
									</p>
								</div>
								<div class="person-stat">
									<p class="text-xs font-medium text-foreground">
										{memberStatus(member)}
									</p>
									<p class="text-xs text-muted-foreground">
										{memberDetail(member, windowDays)}
									</p>
								</div>
							</div>
							{#if member.agents.length > 0 || member.idleAgentCount > 0}
								<ul class="agents" aria-label={`${member.name}'s connected agents`}>
									{#each member.agents as agent (agent.key)}
										<li class="agent">
											<span class="ai-tag" aria-hidden="true">AI</span>
											<span class="min-w-0">
												<span class="text-xs font-medium text-foreground"
													>{agent.name}</span
												>
												<span class="block text-xs text-muted-foreground">
													{#if agent.edits > 0}
														{agent.edits}
														{agent.edits === 1 ? 'edit' : 'edits'} here,
														last {when(agent.lastEditAt)}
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
											{member.idleAgentCount === 1 ? 'agent' : 'agents'}, not
											used here
										</li>
									{/if}
								</ul>
							{/if}
						</li>
					{/each}
				</ul>
				{#if canInvite}
					<button type="button" class="text-link mt-1" onclick={onInvite}>
						<UserPlus class="h-3.5 w-3.5" aria-hidden="true" />
						Invite someone
					</button>
				{/if}
			</div>

			<div class="panel">
				<h3 class="sr-only">Recent activity</h3>
				{#if team.activity.length === 0}
					<p class="py-2 text-sm text-muted-foreground">
						Nothing changed in the last {windowDays} days.
					</p>
				{:else}
					<ul class="feed">
						{#each team.activity as line (line.id)}
							<li {@attach staggerIn()}>
								<span class="feed-dot" aria-hidden="true"
									>{initials(line.actorName)}</span
								>
								<span class="min-w-0">
									{#if line.isNew}<span class="new-dot" aria-label="New"
										></span>{/if}
									{#if canOpen(line)}
										<button
											type="button"
											class="feed-open"
											onclick={() =>
												onOpenEntity(line.entityType, line.entityId!)}
										>
											{activityText(line)}
										</button>
									{:else}
										<span class="text-sm">{activityText(line)}</span>
									{/if}
									{#if line.agentName}<span class="via">via {line.agentName}</span
										>{/if}
									{#if line.count > 1 && line.titles.length > 0}
										<span class="feed-sub"
											>{line.titles.join(', ')}{line.count >
											line.titles.length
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

				<div class="comments">
					<div class="flex items-center gap-2">
						<MessageSquare
							class="h-3.5 w-3.5 text-muted-foreground"
							aria-hidden="true"
						/>
						<h3 class="text-xs font-medium">Comments and updates</h3>
						{#if team.unreadComments > 0}
							<span class="unread-count">{team.unreadComments} unread</span>
						{/if}
					</div>
					{#if team.comments.length === 0}
						<p class="mt-1 text-xs text-muted-foreground">No comments yet.</p>
					{:else}
						<ul class="mt-1">
							{#each team.comments as comment (comment.id)}
								{@const opensItem =
									comment.entityType !== 'project' && !comment.projectName}
								<li class="comment" {@attach staggerIn()}>
									{#if comment.unread}<span class="new-dot" aria-label="Unread"
										></span>{/if}
									{#snippet commentBody()}
										<span class="text-xs text-muted-foreground">
											<span class="font-medium text-foreground"
												>{team?.viewerActorId === comment.authorActorId
													? 'You'
													: firstName(comment.authorName)}</span
											>
											{comment.entityType === 'project'
												? 'posted an update'
												: `on ${comment.entityTitle ? `“${comment.entityTitle}”` : `a ${plural(comment.entityType, 1)}`}`}{comment.projectName
												? ` in ${comment.projectName}`
												: ''} · {when(comment.createdAt)}
										</span>
										<span class="comment-text">{comment.body}</span>
									{/snippet}
									{#if opensItem}
										<button
											type="button"
											class="comment-open"
											onclick={() =>
												onOpenEntity(comment.entityType, comment.entityId)}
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
							<label class="sr-only" for="team-update-input"
								>Post an update to the team</label
							>
							<input
								id="team-update-input"
								type="text"
								bind:value={draft}
								maxlength={10000}
								placeholder="Post an update to the team…"
								autocomplete="off"
								disabled={posting}
							/>
							<button
								type="submit"
								class="post-button"
								disabled={posting || !draft.trim()}
							>
								{posting ? 'Posting…' : 'Post'}
							</button>
						</form>
						{#if postError}
							<p class="mt-1 text-xs text-destructive" role="alert">{postError}</p>
						{/if}
					{/if}
				</div>
			</div>
		</div>
	</section>
{/if}

<style>
	.team-section {
		container-type: inline-size;
		min-width: 0;
	}

	.team-solo {
		display: flex;
		min-width: 0;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		padding: 0 0.25rem;
	}

	.team-header {
		display: flex;
		min-width: 0;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		padding: 0 0.25rem 0.5rem;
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
		font-size: 0.8125rem;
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
		grid-template-columns: 2rem minmax(0, 1fr) auto;
		align-items: center;
		gap: 0.625rem;
		padding: 0.5rem 0;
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
		text-align: right;
		white-space: nowrap;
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
		border-radius: 0.25rem;
		padding: 0 0.25rem;
		font-size: 0.625rem;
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
		font-size: 0.5625rem;
	}

	.feed-open {
		display: inline;
		border-radius: 0.25rem;
		text-align: left;
		font-size: 0.875rem;
		text-decoration: underline;
		text-decoration-color: hsl(var(--border-strong));
		text-underline-offset: 3px;
	}

	.feed-open:hover {
		text-decoration-color: currentColor;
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
		border-radius: 0.3125rem;
		padding: 0 0.3125rem;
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
		border-radius: 0.375rem;
		padding: 0.25rem 0.375rem;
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
		font-size: 0.8125rem;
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
		border-radius: 0.375rem;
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

	.feed-open:focus-visible,
	.comment-open:focus-visible,
	.text-link:focus-visible,
	.post-button:focus-visible,
	.feed-project:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 2px;
	}

	.compose input:focus-visible {
		outline: 2px solid hsl(var(--ring));
		outline-offset: 0;
	}
</style>
