// apps/web/src/lib/components/project/workspace/workspace-data.ts
//
// What the project view (ProjectWorkspace) starts from: a light "home" read (name, state,
// access, parent, emoji) that paints the header at once, and the full project data still
// on its way. The /projects card loads both in the browser (`loadProjectWorkspaceData`);
// the old /projects/[id] route builds the same shape on the server.
import type { ProjectFamilyV1 } from '@buildos/shared-types';
import type { ReaderItem } from '$lib/components/projects/desktop/reader-model';
import type { ProjectEmoji } from '$lib/components/project/emoji/project-emoji';
import {
	fetchProjectFullData,
	type DeferredProjectFullData
} from '$lib/components/project/project-page-data-controller';

export type ProjectWorkspaceAccess = {
	canEdit: boolean;
	canAdmin: boolean;
	canInvite: boolean;
	canViewLogs: boolean;
	isOwner: boolean;
	isAuthenticated: boolean;
	currentActorId: string | null;
};

export type ProjectWorkspaceSkeletonProject = {
	id: string;
	name: string;
	description: string | null;
	icon_svg: string | null;
	icon_concept: string | null;
	icon_generated_at: string | null;
	icon_generation_source: 'auto' | 'manual' | null;
	icon_generation_prompt: string | null;
	state_key: string;
	type_key?: string;
	next_step_short: string | null;
	next_step_long: string | null;
	next_step_source: 'ai' | 'user' | null;
	next_step_updated_at: string | null;
};

/** The home read: everything but the project's records. */
export type ProjectHome = {
	projectId: string;
	project: ProjectWorkspaceSkeletonProject;
	family: ProjectFamilyV1 | null;
	projectEmoji: ProjectEmoji | null;
	access: ProjectWorkspaceAccess;
};

export type ProjectWorkspaceData = ProjectHome & {
	skeleton: true;
	deferredFullData: Promise<DeferredProjectFullData>;
};

function deferFullData(projectId: string): Promise<DeferredProjectFullData> {
	return fetchProjectFullData(projectId, { profile: 'v2-initial' }).then(
		(data) => ({ ok: true as const, data }),
		(cause: unknown) => ({
			ok: false as const,
			error: cause instanceof Error ? cause.message : 'Failed to load project data'
		})
	);
}

export class ProjectHomeError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

async function fetchProjectHome(projectId: string): Promise<ProjectHome> {
	const response = await fetch(`/api/onto/projects/${encodeURIComponent(projectId)}/home`);
	const payload = (await response.json().catch(() => null)) as {
		data?: ProjectHome;
		error?: string;
	} | null;
	if (!response.ok || !payload?.data) {
		throw new ProjectHomeError(
			payload?.error || 'This project could not be opened.',
			response.status
		);
	}
	return payload.data;
}

/** Both reads start together; the header waits only for the light one. */
export async function loadProjectWorkspaceData(projectId: string): Promise<ProjectWorkspaceData> {
	const deferredFullData = deferFullData(projectId);
	const home = await fetchProjectHome(projectId);
	return { ...home, skeleton: true, deferredFullData };
}

/**
 * Inside a /projects card the card owns the address and history: docs, tasks and goals
 * open through the desktop's reader (`?open=kind:id`, Back closes it), the card handles
 * Escape and the reader keys (it calls `handleKey`), and tabs are not written to the URL.
 */
export type EmbeddedHost = {
	reader: ReaderItem | null;
	onOpenItem: (item: ReaderItem) => void;
	onCloseItem: () => void;
	/** Moves a doc or task to another project (the desktop's picker and confirm, with Undo). */
	onMoveItem?: (item: { kind: 'document' | 'task'; id: string }, anchor: HTMLElement) => void;
};

/** A tool that opens inside a project's card, in place of the tabs (they were pages once). */
export type ProjectTool =
	| {
			kind: 'organize';
			/** The second project to move things into. */
			withId: string | null;
			/** `document:<id>` or `task:<id>`: the item to start moving. */
			ref: string | null;
			/** Open on History (a saved move's Undo after Organize closed). */
			history: boolean;
	  }
	| { kind: 'consolidate'; runId: string };
