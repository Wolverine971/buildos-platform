<!-- apps/web/src/lib/components/agent/ProjectFocusSelector.svelte -->
<!--
  Changing what an open project chat is about. The same screen as the start of a
  project chat (ProjectChatPicker), with the current focus marked.
-->
<script lang="ts">
	import type { FocusEntitySummary, ProjectFocus } from '@buildos/shared-types';
	import type { FocusEntityType } from './project-entity-browser';
	import ProjectChatPicker from './ProjectChatPicker.svelte';

	interface Props {
		projectId: string;
		projectName: string;
		currentFocus: ProjectFocus | null;
		onSelect: (focus: ProjectFocus) => void;
	}

	let { projectId, projectName, currentFocus, onSelect }: Props = $props();

	const entityFocusType = $derived<FocusEntityType | null>(
		currentFocus?.focusType && currentFocus.focusType !== 'project-wide'
			? (currentFocus.focusType as FocusEntityType)
			: null
	);

	function handleProjectWide() {
		if (!projectId) return;
		onSelect({
			focusType: 'project-wide',
			focusEntityId: null,
			focusEntityName: null,
			projectId,
			projectName
		});
	}

	function handleEntitySelect(entity: FocusEntitySummary, type: FocusEntityType) {
		if (!projectId) return;
		onSelect({
			focusType: type,
			focusEntityId: entity.id,
			focusEntityName: entity.name,
			projectId,
			projectName
		});
	}
</script>

<ProjectChatPicker
	{projectId}
	{projectName}
	wholeProjectActive={currentFocus?.focusType === 'project-wide'}
	initialType={entityFocusType ?? 'task'}
	activeFocusType={entityFocusType}
	activeFocusEntityId={currentFocus?.focusEntityId ?? null}
	onWholeProject={handleProjectWide}
	onSelectEntity={handleEntitySelect}
/>
