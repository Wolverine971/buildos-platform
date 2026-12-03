<!-- apps/web/src/lib/components/agent/ProjectChatPicker.svelte -->
<!--
  What in one project the chat is about: the whole project, or one task, doc, goal, plan,
  milestone or risk. Opens under the project's Workspace tile so it reads as the project
  you just tapped. Shared by the start of a project chat (ProjectActionSelector) and by
  changing focus mid-chat (ProjectFocusSelector), so both look the same.
-->
<script lang="ts">
	import { ChevronRight, CircleCheck } from '$lib/icons/lucide';
	import type { FocusEntitySummary } from '@buildos/shared-types';
	import DesktopTile from '$lib/components/projects/desktop/DesktopTile.svelte';
	import { pickedProject, pickedProjectLook } from '../chat/project-selector-browser';
	import type { FocusEntityType } from './project-entity-browser';
	import ProjectEntityList from './ProjectEntityList.svelte';

	interface Props {
		projectId: string;
		projectName: string;
		/** The chat's focus now, when changing it mid-chat. */
		wholeProjectActive?: boolean;
		initialType?: FocusEntityType;
		activeFocusType?: FocusEntityType | null;
		activeFocusEntityId?: string | null;
		onWholeProject: () => void;
		onSelectEntity: (entity: FocusEntitySummary, type: FocusEntityType) => void;
	}

	let {
		projectId,
		projectName,
		wholeProjectActive = false,
		initialType = 'task',
		activeFocusType = null,
		activeFocusEntityId = null,
		onWholeProject,
		onSelectEntity
	}: Props = $props();

	const summary = $derived(pickedProject(projectId));
	const tileProject = $derived(
		summary ?? { id: projectId, name: projectName, emoji: null as string[] | null }
	);
	const look = $derived(pickedProjectLook(projectId));
</script>

<div class="flex h-full min-h-0 flex-col bg-muted">
	<div class="min-h-0 flex-1 overflow-y-auto">
		<div class="px-3 py-3 sm:px-5 sm:py-5">
			<div class="mx-auto w-full max-w-3xl">
				<!-- The project, as its tile -->
				<div class="flex items-center gap-3">
					<span class="inline-flex shrink-0" data-zoom-tile={projectId}>
						<DesktopTile project={tileProject} size="md" {look} />
					</span>
					<div class="min-w-0">
						<h2
							class="truncate text-base font-semibold text-foreground sm:text-lg"
							title={projectName}
						>
							{projectName}
						</h2>
						<p class="text-xs text-muted-foreground sm:text-sm">
							Talk about the whole project, or pick one thing in it.
						</p>
					</div>
				</div>

				<!-- The whole project -->
				<button
					type="button"
					onclick={onWholeProject}
					aria-pressed={wholeProjectActive}
					class="group mt-4 flex w-full items-center gap-3 rounded-xl border bg-card p-3 text-left shadow-ink pressable tx tx-frame tx-weak transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:p-3.5 {wholeProjectActive
						? 'border-accent bg-accent/10'
						: 'border-accent/50 hover:border-accent hover:bg-accent/5'}"
				>
					<span class="min-w-0 flex-1">
						<span class="flex items-center gap-2">
							<span class="text-sm font-semibold text-foreground sm:text-base"
								>The whole project</span
							>
							{#if wholeProjectActive}
								<span
									class="inline-flex items-center gap-1 rounded-full border border-accent/30 bg-accent/15 px-1.5 py-0.5 text-2xs font-semibold text-accent"
								>
									<CircleCheck class="h-3 w-3" />
									Now
								</span>
							{/if}
						</span>
						<span class="mt-0.5 block text-xs text-muted-foreground sm:text-sm">
							Tasks, docs, goals, everything in it.
						</span>
					</span>
					<span
						class="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent px-3 py-1.5 text-xs font-semibold text-accent-foreground shadow-ink"
					>
						Chat
						<ChevronRight
							class="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5"
						/>
					</span>
				</button>

				<h3 class="mb-2 mt-6 text-sm font-medium text-foreground">Or one thing in it</h3>
				<ProjectEntityList
					{projectId}
					{initialType}
					{activeFocusType}
					{activeFocusEntityId}
					{onSelectEntity}
				/>
			</div>
		</div>
	</div>
</div>
