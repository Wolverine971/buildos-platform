// apps/web/src/lib/components/ontology/linked-entities/linked-entities-icons.ts
import {
	AlertTriangle,
	Calendar,
	FileText,
	Flag,
	Layers,
	ListChecks,
	ClipboardList,
	Target,
	type Icon
} from '$lib/icons/lucide';
import type { EntityKind } from './linked-entities.types';

/** One icon per linked kind, shared by the linked list and its add buttons. */
export const ENTITY_KIND_ICONS: Record<EntityKind, Icon> = {
	task: ListChecks,
	plan: Layers,
	goal: Target,
	milestone: Flag,
	document: FileText,
	risk: AlertTriangle,
	event: Calendar,
	requirement: ClipboardList
};
