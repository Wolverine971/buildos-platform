// apps/web/src/lib/components/landing/public-project-preview/lib/public-project-types.ts
/**
 * Shared types for the read-only public project preview suite on the landing page.
 *
 * Mirrors the response shapes from:
 * - GET /api/public/projects
 * - GET /api/public/projects/[id]/graph
 */

import type { GraphSourceData } from '$lib/components/ontology/graph/lib/graph.types';
import type { OntoEvent } from '$lib/types/onto';
import type { DocStructure } from '$lib/types/onto-api';
/** The featured public example project, "Fading Crown" (owned by the demo account). */
export const FADING_CROWN_PROJECT_ID = 'e81e7114-b6f7-4013-8052-13c792b6fdc5';
export const HAIL_MARY_PROJECT_ID = '33333333-3333-3333-3333-333333333333';

/** Art direction for the public gallery until a project has its own saved tile. */
export const EXAMPLE_TILE_EMOJI: Partial<Record<string, [string, string]>> = {
	[FADING_CROWN_PROJECT_ID]: ['👑', '📖'],
	'55555555-5555-5555-5555-555555555555': ['🌹', '🧚'],
	'44444444-4444-4444-4444-444444444444': ['🐉', '❄️'],
	'11111111-1111-1111-1111-111111111111': ['🔔', '📜'],
	'22222222-2222-2222-2222-222222222222': ['🌕', '🚀'],
	[HAIL_MARY_PROJECT_ID]: ['🛰️', '🎵'],
	'66666666-6666-6666-6666-666666666666': ['⚛️', '🏛️']
};

export interface PublicProjectSummary {
	id: string;
	name: string;
	description: string | null;
	props: Record<string, unknown> | null;
	start_at: string | null;
	end_at: string | null;
	emoji?: string[] | null;
	/** Featured examples appear first in the workspace. */
	featured?: boolean;
}

export interface PublicProjectInfo {
	id: string;
	name: string;
	emoji?: string[] | null;
	description: string | null;
	props: Record<string, unknown> | null;
	state_key: string;
	start_at: string | null;
	end_at: string | null;
	type_key?: string | null;
	icon_svg?: string | null;
	icon_concept?: string | null;
	doc_structure?: DocStructure | null;
	next_step_short?: string | null;
	next_step_long?: string | null;
	next_step_source?: 'ai' | 'user' | null;
	next_step_updated_at?: string | null;
}

export type PublicProjectSource = GraphSourceData & {
	events?: OntoEvent[];
};

export interface PublicProjectFullData {
	source: PublicProjectSource;
	project: PublicProjectInfo;
}

/**
 * The example preview can be rendered at two viewports so visitors can see
 * what BuildOS looks like on desktop and on mobile.
 */
export type ViewportMode = 'desktop' | 'mobile';

/**
 * Hand-curated commander/lead names for known public projects.
 * Falls back to project.props.commander when unavailable.
 */
export const PROJECT_COMMANDERS: Record<string, string> = {
	'11111111-1111-1111-1111-111111111111': 'General George Washington',
	'22222222-2222-2222-2222-222222222222': 'NASA Administrator James E. Webb',
	[HAIL_MARY_PROJECT_ID]: 'Dr. Ryland Grace',
	'44444444-4444-4444-4444-444444444444': 'George R.R. Martin',
	'55555555-5555-5555-5555-555555555555': 'Sarah J. Maas',
	'66666666-6666-6666-6666-666666666666': 'Brigadier General Leslie R. Groves'
};

export function getCommander(
	projectId: string | null,
	props: Record<string, unknown> | null | undefined
): string | undefined {
	if (!projectId) return undefined;
	const hardcoded = PROJECT_COMMANDERS[projectId];
	if (hardcoded) return hardcoded;
	const fromProps = (props as Record<string, unknown> | undefined)?.commander;
	return typeof fromProps === 'string' ? fromProps : undefined;
}
