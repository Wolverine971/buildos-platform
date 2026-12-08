<!-- apps/web/src/routes/oauth/authorize/+page.svelte -->
<script lang="ts">
	import type { ActionData, PageData } from './$types';
	import { onMount } from 'svelte';
	import SEOHead from '$lib/components/SEOHead.svelte';
	import {
		initialProjectSelection,
		readConnectProjectHint
	} from '$lib/utils/connect-project-hint';
	import {
		Lock,
		Pencil,
		ExternalLink,
		ShieldCheck,
		FolderOpen,
		ListChecks,
		Check
	} from 'lucide-svelte';

	let { data, form }: { data: PageData; form?: ActionData } = $props();
	const scopes = $derived(data.authorization.scope.split(' '));
	const supportsRead = $derived(scopes.includes('buildos.read'));
	const supportsWrite = $derived(scopes.includes('buildos.write'));
	let scopeMode = $derived<'read_only' | 'read_write' | null>(
		form?.choices?.scopeMode === 'read_write' && supportsWrite
			? 'read_write'
			: supportsRead
				? 'read_only'
				: null
	);
	let selectedProjects = $derived(
		data.projects
			.filter((project) => form?.choices?.projectIds.includes(project.id))
			.map((project) => project.id)
	);
	let projectScope = $derived<'all_unrestricted' | 'selected'>(
		form?.choices?.projectScope ?? 'all_unrestricted'
	);
	/** A shared project pre-ticked because setup's "catch me up" door just sent them here. */
	let hintedProjectName = $state<string | null>(null);

	// "All my projects" leaves shared projects out, so someone connecting an AI to a project
	// they joined would approve a connection that can't see it. Start them on the right choice.
	onMount(() => {
		if (form?.choices) return;
		const start = initialProjectSelection(data.projects, readConnectProjectHint());
		if (start.scope === 'all_unrestricted') return;
		projectScope = start.scope;
		selectedProjects = start.ids;
		hintedProjectName =
			data.projects.find((project) => project.id === start.hinted)?.name ?? null;
	});

	const hiddenFields = $derived([
		['client_id', data.authorization.client_id],
		['redirect_uri', data.authorization.redirect_uri],
		['response_type', data.authorization.response_type],
		['scope', data.authorization.scope],
		['state', data.authorization.state ?? ''],
		['code_challenge', data.authorization.code_challenge],
		['code_challenge_method', data.authorization.code_challenge_method],
		['resource', data.authorization.resource]
	]);
	// A failed form action re-runs the page load at the form URL.
	const consentAction = $derived('?/authorize&' + new URLSearchParams(hiddenFields).toString());
</script>

<SEOHead
	title="Connect BuildOS Connector"
	description="Approve scoped BuildOS Connector access."
	canonical="https://build-os.com/oauth/authorize"
	noindex
/>

<div class="min-h-screen bg-background px-4 py-10 sm:px-6 sm:py-14">
	<div class="mx-auto max-w-2xl">
		<!-- Header -->
		<div class="mb-8 flex items-center gap-4">
			<div
				class="tx tx-bloom tx-weak flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border border-border bg-card shadow-ink"
			>
				<img src="/brain-bolt-80.png" alt="" class="h-9 w-9" />
			</div>
			<div class="min-w-0">
				<p class="text-xs font-medium uppercase tracking-wider text-muted-foreground">
					BuildOS Connector
				</p>
				<h1 class="mt-0.5 text-2xl font-bold text-foreground sm:text-3xl">
					Connect to BuildOS
				</h1>
			</div>
		</div>

		<!-- Connection summary -->
		<div
			class="mb-6 rounded-lg border border-border bg-card p-5 shadow-ink tx tx-grain tx-weak"
		>
			<div class="flex items-start justify-between gap-4">
				<div class="min-w-0">
					<p class="text-xs font-medium uppercase tracking-wider text-muted-foreground">
						Requesting access
					</p>
					<p class="mt-1 truncate text-lg font-semibold text-foreground">
						{data.authorization.client_name}
					</p>
					{#if data.userEmail}
						<p class="mt-1 text-sm text-muted-foreground">
							for <span class="font-medium text-foreground">{data.userEmail}</span>
						</p>
					{/if}
					<p class="mt-1 text-sm text-muted-foreground">
						Approving sends you to
						<span class="break-all font-medium text-foreground"
							>{data.authorization.redirect_host}</span
						>
					</p>
					{#if !data.authorization.name_verified}
						<p class="mt-2 text-xs text-warning">
							This app named itself. BuildOS hasn't verified who runs it, so only
							approve if you just started connecting it from that site.
						</p>
					{/if}
				</div>
				{#if data.authorization.client_uri}
					<a
						href={data.authorization.client_uri}
						target="_blank"
						rel="noreferrer"
						class="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
					>
						<ExternalLink class="h-3.5 w-3.5" />
						Client info
					</a>
				{/if}
			</div>
		</div>

		{#if data.retainedAccess}
			<form
				method="POST"
				action={consentAction}
				class="mb-6 space-y-4 rounded-lg border border-border bg-card p-6 shadow-ink"
			>
				{#each hiddenFields as [name, value] (name)}<input
						type="hidden"
						{name}
						{value}
					/>{/each}
				<input type="hidden" name="grant_id" value={data.retainedAccess.grant_id} />
				<input
					type="hidden"
					name="retained_policy"
					value={JSON.stringify(data.retainedAccess.policy)}
				/>
				<h2 class="text-lg font-semibold">Reconnect with access you already approved</h2>
				<p>
					Access this connection retains: {data.retainedAccess.policy.scope_mode ===
					'read_write'
						? 'read and write'
						: 'read-only'} base access to {data.retainedAccess.policy
						.project_scope_mode === 'all_unrestricted'
						? 'all eligible owned projects'
						: 'selected projects'}.
				</p>
				<details>
					<summary>Existing base operations and projects</summary>
					<pre class="overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(
							{
								operations: data.retainedAccess.policy.allowed_ops,
								projects: data.retainedAccess.policy.allowed_project_ids
							},
							null,
							2
						)}</pre>
				</details>
				<h3 class="font-medium">Additional access you approved</h3>
				<ul class="list-inside list-disc">
					{#each data.retainedAccess.policy.rules as rule (rule.id)}<li>
							{rule.capability} in {data.projects.find(
								(p) => p.id === rule.project_id
							)?.name ?? 'an approved project'}
						</li>{/each}
				</ul>
				<p class="text-sm text-muted-foreground">
					This supplies a write-capable credential for those permissions. Chats using this
					connection share its access. You can revoke access in connection settings.
				</p>
				<button
					name="decision"
					value="retain_scoped"
					class="rounded-md bg-accent px-4 py-2 text-accent-foreground"
					>Reconnect with retained access</button
				>
			</form>
			<h2 class="mb-4 font-semibold">Or explicitly replace base permissions</h2>
		{/if}
		<form method="POST" action={consentAction} class="space-y-6">
			{#each hiddenFields as [name, value] (name)}
				<input type="hidden" {name} {value} />
			{/each}

			{#if form?.error}
				<div
					class="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive"
				>
					<span>{form.error}</span>
				</div>
			{/if}

			<!-- Permission level -->
			<section class="rounded-lg border border-border bg-card p-6 shadow-ink">
				<header class="mb-4">
					<h2 class="text-base font-semibold text-foreground">Permission level</h2>
					<p class="mt-1 text-sm text-muted-foreground">
						Choose what you want {data.authorization.client_name} to do.
					</p>
				</header>

				<div class="space-y-3">
					{#if supportsRead}
						<label
							class="group relative flex cursor-pointer gap-3 rounded-lg border p-4 transition-colors"
							class:border-accent={scopeMode === 'read_only'}
							class:bg-accent={false}
							class:bg-muted={scopeMode === 'read_only'}
							class:border-border={scopeMode !== 'read_only'}
							class:bg-background={scopeMode !== 'read_only'}
						>
							<input
								type="radio"
								name="scope_mode"
								value="read_only"
								bind:group={scopeMode}
								class="mt-1 h-4 w-4 shrink-0 accent-foreground"
							/>
							<span class="min-w-0 flex-1">
								<span class="flex items-center gap-2">
									<Lock class="h-4 w-4 text-muted-foreground" />
									<span class="font-medium text-foreground">Read only</span>
								</span>
								<span
									class="mt-1.5 block text-sm leading-relaxed text-muted-foreground"
								>
									Find project information and get summaries.
								</span>
							</span>
						</label>
					{:else}
						<p class="text-sm text-muted-foreground">
							This app requires write access. Choose Read and write to connect, or
							deny the request.
						</p>
					{/if}

					{#if supportsWrite}
						<label
							class="group relative flex cursor-pointer gap-3 rounded-lg border p-4 transition-colors"
							class:border-accent={scopeMode === 'read_write'}
							class:bg-muted={scopeMode === 'read_write'}
							class:border-border={scopeMode !== 'read_write'}
							class:bg-background={scopeMode !== 'read_write'}
						>
							<input
								type="radio"
								name="scope_mode"
								value="read_write"
								bind:group={scopeMode}
								required={!supportsRead}
								class="mt-1 h-4 w-4 shrink-0 accent-foreground"
							/>
							<span class="min-w-0 flex-1">
								<span class="flex items-center gap-2">
									<Pencil class="h-4 w-4 text-muted-foreground" />
									<span class="font-medium text-foreground">Read and write</span>
								</span>
								<span
									class="mt-1.5 block text-sm leading-relaxed text-muted-foreground"
								>
									Also create and update projects, tasks, documents, goals, plans,
									milestones, and risks, and link them together. This includes new
									projects, even when scoped to selected projects below.
								</span>
							</span>
						</label>
						{#if scopeMode === 'read_write'}
							<label class="flex cursor-pointer items-start gap-3 px-4 py-2">
								<input
									type="checkbox"
									name="allow_table_create"
									checked={form?.choices?.allowTableCreate === true}
									class="mt-1 h-4 w-4 shrink-0 accent-foreground"
								/>
								<span>
									<span class="block text-sm font-medium"
										>Create or import a table</span
									>
									<span class="block text-sm text-muted-foreground">
										Create a new table from columns and rows, CSV, or pasted
										spreadsheet data.
									</span>
								</span>
							</label>
						{/if}
					{:else}
						<p class="text-sm text-muted-foreground">
							This client requested read-only access. To save work, start from a
							connection that offers write tools. <a
								href="/integrations"
								target="_blank"
								rel="noreferrer"
								class="underline">Agent setup guides</a
							>
						</p>
					{/if}
				</div>
			</section>

			<!-- Project access -->
			<section class="rounded-lg border border-border bg-card p-6 shadow-ink">
				<header class="mb-4">
					<h2 class="text-base font-semibold text-foreground">Project access</h2>
					<p class="mt-1 text-sm text-muted-foreground">
						For a shared project, choose Only selected projects and check its name. When
						reconnecting, check every project this connection should keep. Your approval
						replaces its previous selection.
					</p>
					{#if hintedProjectName}
						<p class="mt-2 text-sm font-medium text-foreground">
							{hintedProjectName} is ticked below because you just joined it.
						</p>
					{/if}
				</header>

				<div class="space-y-3">
					<label
						class="flex cursor-pointer gap-3 rounded-lg border p-4 transition-colors"
						class:border-accent={projectScope === 'all_unrestricted'}
						class:bg-muted={projectScope === 'all_unrestricted'}
						class:border-border={projectScope !== 'all_unrestricted'}
						class:bg-background={projectScope !== 'all_unrestricted'}
					>
						<input
							type="radio"
							name="project_scope"
							value="all_unrestricted"
							bind:group={projectScope}
							class="mt-1 h-4 w-4 shrink-0 accent-foreground"
						/>
						<span class="min-w-0 flex-1">
							<span class="flex items-center gap-2">
								<FolderOpen class="h-4 w-4 text-muted-foreground" />
								<span class="font-medium text-foreground"
									>All standard projects</span
								>
							</span>
							<span
								class="mt-1.5 block text-sm leading-relaxed text-muted-foreground"
							>
								Includes standard projects you own now or create later. Shared and
								restricted projects require explicit connector access, and public
								pages never count as permission.
							</span>
						</span>
					</label>

					<label
						class="flex cursor-pointer gap-3 rounded-lg border p-4 transition-colors"
						class:border-accent={projectScope === 'selected'}
						class:bg-muted={projectScope === 'selected'}
						class:border-border={projectScope !== 'selected'}
						class:bg-background={projectScope !== 'selected'}
					>
						<input
							type="radio"
							name="project_scope"
							value="selected"
							bind:group={projectScope}
							class="mt-1 h-4 w-4 shrink-0 accent-foreground"
						/>
						<span class="min-w-0 flex-1">
							<span class="flex items-center gap-2">
								<ListChecks class="h-4 w-4 text-muted-foreground" />
								<span class="font-medium text-foreground"
									>Only selected projects</span
								>
							</span>
							<span
								class="mt-1.5 block text-sm leading-relaxed text-muted-foreground"
							>
								Choose individual projects, including projects shared with you.
								Projects you create later won't be visible to it unless you share
								them. With write access, new projects it creates are added
								automatically.
							</span>
						</span>
					</label>
				</div>

				{#if projectScope === 'selected'}
					<p class="mt-3 text-sm font-medium">
						{selectedProjects.length} selected. {selectedProjects.length === 0
							? 'Select a project to give this connection access to existing work.'
							: ''}
					</p>
					<div
						class="mt-4 max-h-72 overflow-y-auto rounded-lg border border-border bg-background p-2"
					>
						{#if data.projects.length === 0}
							<div class="flex flex-col items-center gap-2 px-4 py-8 text-center">
								<FolderOpen class="h-6 w-6 text-muted-foreground" />
								<p class="text-sm text-muted-foreground">
									No projects are available yet.
								</p>
							</div>
						{:else}
							<ul class="space-y-1">
								{#each data.projects as project (project.id)}
									<li>
										<label
											class="flex cursor-pointer items-start gap-3 rounded-md p-2.5 transition-colors hover:bg-muted/60"
										>
											<input
												type="checkbox"
												name="project_ids"
												value={project.id}
												bind:group={selectedProjects}
												class="mt-0.5 h-4 w-4 shrink-0 accent-foreground"
											/>
											<span class="min-w-0 flex-1">
												<span
													class="block truncate text-sm font-medium text-foreground"
												>
													{project.name}{project.is_shared
														? ' · Shared with you'
														: ''}{project.is_restricted
														? ' · Restricted'
														: ''}
												</span>
												{#if project.description}
													<span
														class="mt-0.5 block truncate text-xs text-muted-foreground"
													>
														{project.description}
													</span>
												{/if}
											</span>
										</label>
									</li>
								{/each}
							</ul>
						{/if}
					</div>
				{/if}
			</section>

			<p class="text-sm text-muted-foreground">
				If you previously enabled <strong>Projects shared with me</strong> for this
				connection, it also includes eligible shared projects. You can review that setting
				in
				<a
					class="underline"
					href="/profile?tab=people#agents"
					target="_blank"
					rel="noreferrer">People &amp; agents</a
				>.
			</p>

			<!-- Security callout -->
			<section
				class="flex items-start gap-3 rounded-lg border border-border bg-muted/40 p-4 text-sm text-muted-foreground"
			>
				<ShieldCheck class="mt-0.5 h-5 w-5 shrink-0 text-foreground/70" />
				<div class="space-y-1.5">
					<p class="font-medium text-foreground">Your data stays under your control.</p>
					<ul class="space-y-1">
						<li class="flex items-start gap-2">
							<Check class="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground/60" />
							<span>Tokens are stored as hashes — never in plaintext.</span>
						</li>
						<li class="flex items-start gap-2">
							<Check class="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground/60" />
							<span>Every tool call is audited.</span>
						</li>
						<li class="flex items-start gap-2">
							<Check class="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground/60" />
							<span>You can revoke this connector from BuildOS at any time.</span>
						</li>
					</ul>
				</div>
			</section>

			<!-- Actions -->
			<div
				class="flex flex-col-reverse gap-3 border-t border-border pt-6 sm:flex-row sm:justify-end"
			>
				<button
					type="submit"
					name="decision"
					value="deny"
					formnovalidate
					class="rounded-lg border border-border bg-card px-5 py-3 text-sm font-medium text-foreground transition-colors hover:bg-muted"
				>
					Deny
				</button>
				<button
					type="submit"
					name="decision"
					value="approve"
					class="rounded-lg bg-foreground px-5 py-3 text-sm font-semibold text-background shadow-ink transition-opacity hover:opacity-90"
				>
					{(scopeMode === 'read_write' || !supportsRead) && supportsWrite
						? 'Approve read and write'
						: 'Approve read-only access'}
				</button>
			</div>
		</form>
	</div>
</div>
