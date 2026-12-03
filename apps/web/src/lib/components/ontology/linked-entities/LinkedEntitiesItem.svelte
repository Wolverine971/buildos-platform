<!-- apps/web/src/lib/components/ontology/linked-entities/LinkedEntitiesItem.svelte -->
<!--
	One linked item: kind icon + name, opens the item on click. In edit mode it shows a
	remove button instead of the kind/date hint.

	Documentation: /apps/web/docs/features/ontology/LINKED_ENTITIES_COMPONENT.md
-->
<script lang="ts">
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { X } from 'lucide-svelte';
	import type { LinkedEntity, EntityKind, EntitySectionConfig } from './linked-entities.types';
	import { getEntityDisplayName, formatRelationshipLabel } from './linked-entities.types';
	import { ENTITY_KIND_ICONS } from './linked-entities-icons';
	import { taskDateForDisplay } from '$lib/utils/date-only-semantics';
	import {
		RELATIONSHIP_DIRECTIONS,
		getRelationshipLabel,
		type RelationshipType
	} from '$lib/services/ontology/edge-direction';

	interface Props {
		entity: LinkedEntity;
		config: EntitySectionConfig;
		editing?: boolean;
		onRemove?: (entity: LinkedEntity, kind: EntityKind) => void;
		onClick?: (kind: EntityKind, id: string) => void;
	}

	let { entity, config, editing = false, onRemove, onClick }: Props = $props();

	const kind = $derived(config.kind);
	const Icon = $derived(ENTITY_KIND_ICONS[config.kind]);
	const displayName = $derived(getEntityDisplayName(entity));
	const isFinished = $derived(
		entity.state_key === 'done' ||
			entity.state_key === 'completed' ||
			entity.state_key === 'achieved'
	);
	const dueLabel = $derived(
		entity.due_at
			? (taskDateForDisplay(entity.due_at)?.toLocaleDateString(undefined, {
					month: 'short',
					day: 'numeric'
				}) ?? null)
			: null
	);
	const relationshipLabel = $derived.by(() => {
		const rel = entity.edge_rel || '';
		if (rel in RELATIONSHIP_DIRECTIONS) {
			const label = getRelationshipLabel(
				rel as RelationshipType,
				entity.edge_direction === 'outgoing'
			);
			return label ?? '';
		}
		return formatRelationshipLabel(rel);
	});

	function handleClick() {
		onClick?.(kind, entity.id);
	}

	function handleRemove(e: MouseEvent) {
		e.stopPropagation();
		onRemove?.(entity, kind);
	}
</script>

<li {@attach staggerIn()} class="group flex items-center gap-1 pr-1.5">
	<button
		type="button"
		class="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring pressable"
		onclick={handleClick}
		title={relationshipLabel ? `${config.label} · ${relationshipLabel}` : config.label}
	>
		<Icon class="h-4 w-4 shrink-0 {config.iconColor}" />
		<span
			class="min-w-0 flex-1 truncate text-sm {isFinished
				? 'text-muted-foreground line-through decoration-muted-foreground/50'
				: 'text-foreground'}"
		>
			{displayName}
		</span>
		{#if !editing}
			<span class="shrink-0 text-2xs text-muted-foreground">
				{dueLabel ? `${config.label} · ${dueLabel}` : config.label}
			</span>
		{/if}
	</button>

	{#if editing}
		<button
			type="button"
			class="shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus:outline-none focus-visible:ring-2 focus-visible:ring-destructive pressable"
			onclick={handleRemove}
			aria-label="Remove link to {displayName}"
		>
			<X class="h-3.5 w-3.5" />
		</button>
	{/if}
</li>
