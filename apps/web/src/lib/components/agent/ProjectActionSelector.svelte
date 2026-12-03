<!-- apps/web/src/lib/components/agent/ProjectActionSelector.svelte -->
<!--
  Opening screen for a project chat, shown after a project tile is tapped on the
  start screen: the whole project, or one item in it (ProjectChatPicker).
-->
<script lang="ts">
	import type { FocusEntitySummary, ProjectFocus } from '@buildos/shared-types';
	import type { FocusEntityType } from './project-entity-browser';
	import type { ProjectAction } from './agent-chat.types';
	import ProjectChatPicker from './ProjectChatPicker.svelte';

	interface Props {
		projectId: string;
		projectName: string;
		onSelectAction: (action: ProjectAction) => void;
		onSelectFocus: (focus: ProjectFocus) => void;
	}

	let { projectId, projectName, onSelectAction, onSelectFocus }: Props = $props();

	function handleEntitySelect(entity: FocusEntitySummary, type: FocusEntityType) {
		if (!projectId) return;
		onSelectFocus({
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
	onWholeProject={() => onSelectAction('workspace')}
	onSelectEntity={handleEntitySelect}
/>
