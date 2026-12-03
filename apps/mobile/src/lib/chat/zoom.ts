// apps/mobile/src/lib/chat/zoom.ts
//
// The chat as one zoom, as on the website (AgentChatModal + agent-chat-shell-router): a path
// Everything › a folder › a project › one thing in it, Back going up exactly one step, and
// folders that open in place on the opening screen. Pure, so vitest can load it.
import type { DesktopProject } from '@buildos/api-client';

import { arrangeDesktop, isCurrent, isTile, sortRecent } from '@/lib/desktop';

import { type ChatTarget, FOCUS_WORD } from './context';

// ---------------------------------------------------------------------------------------------
// The opening screen's tiles: the Workspace's own grid (current projects, folders as one tile)

/** Current projects directly inside this one, most recently active first. */
export function currentChildren(
	projects: readonly DesktopProject[],
	parentId: string
): DesktopProject[] {
	return sortRecent(
		projects.filter(
			(project) =>
				isTile(project) && project.parent_project_id === parentId && isCurrent(project)
		),
		projects
	);
}

export type OpeningTiles = {
	/** The grid, in the Workspace's Recent order. Searching: every match, flat. */
	tiles: DesktopProject[];
	/** Folder id → the current projects inside it (only folders that have any). */
	inside: Map<string, DesktopProject[]>;
	/** While searching: tile id → its folder's name, for an "in Folder" line. */
	parentNames: Map<string, string>;
	searching: boolean;
};

/** The same tiles as the Workspace tab (arrangeDesktop, Recent), the Workspace row left out. */
export function openingTiles(
	projects: readonly DesktopProject[] | undefined,
	query = ''
): OpeningTiles {
	const list = projects ?? [];
	const arrangement = arrangeDesktop(list, { sort: 'recent', query });
	const tiles = arrangement.groups.flatMap((group) => group.projects);
	const inside = new Map<string, DesktopProject[]>();
	if (!arrangement.searching) {
		for (const tile of tiles) {
			const children = currentChildren(list, tile.id);
			if (children.length) inside.set(tile.id, children);
		}
	}
	return {
		tiles,
		inside,
		parentNames: arrangement.parentNames,
		searching: arrangement.searching
	};
}

export type GridLine =
	| { kind: 'row'; key: string; tiles: DesktopProject[] }
	/** An opened folder, right under its row. `column` is where the folder sits (the notch). */
	| { kind: 'folder'; key: string; folder: DesktopProject; column: number };

/**
 * The grid as rows of `columns`, with an opened folder's panel inserted right after the row
 * that holds the folder, so the other tiles stay where they were.
 */
export function gridLines(
	tiles: readonly DesktopProject[],
	columns: number,
	openFolderId: string | null
): GridLine[] {
	const perRow = Math.max(1, Math.floor(columns));
	const lines: GridLine[] = [];
	for (let start = 0; start < tiles.length; start += perRow) {
		const row = tiles.slice(start, start + perRow);
		lines.push({ kind: 'row', key: `row-${row[0]!.id}`, tiles: row });
		const at = openFolderId ? row.findIndex((tile) => tile.id === openFolderId) : -1;
		if (at >= 0) {
			lines.push({
				kind: 'folder',
				key: `folder-${row[at]!.id}`,
				folder: row[at]!,
				column: at
			});
		}
	}
	return lines;
}

/**
 * Coming back out to the opening screen from a project: the folder to open so that project's
 * tile is in view (its folder, or itself when it is a folder's main project), else none.
 */
export function folderToReveal(
	projects: readonly DesktopProject[] | undefined,
	projectId: string | null
): string | null {
	if (!projectId) return null;
	const { tiles, inside } = openingTiles(projects);
	if (inside.has(projectId)) return projectId;
	const project = (projects ?? []).find((candidate) => candidate.id === projectId);
	const parentId = project?.parent_project_id ?? null;
	return parentId && inside.has(parentId) && tiles.some((tile) => tile.id === parentId)
		? parentId
		: null;
}

/** The folder a project sits in, when that folder is a tile (for the path). */
export function folderOf(
	projects: readonly DesktopProject[] | undefined,
	projectId: string
): DesktopProject | null {
	const list = projects ?? [];
	const project = list.find((candidate) => candidate.id === projectId);
	const parentId = project?.parent_project_id;
	if (!parentId) return null;
	return list.find((candidate) => candidate.id === parentId && isTile(candidate)) ?? null;
}

// ---------------------------------------------------------------------------------------------
// Where you are: the screens, the path, and one step up

/** The opening screen, one project's "what in it" screen, or the chat itself. */
export type ZoomStage = 'pick' | 'project' | 'chat';

export type ZoomState = {
	stage: ZoomStage;
	target: ChatTarget;
	/** The chat has a conversation in it: going up then never empties it. */
	hasMessages: boolean;
	/** The in-project picker is open over a chat (the focus sheet). */
	pickerOpen: boolean;
};

export type StepUp =
	| { to: 'close-picker' }
	| { to: 'start'; revealProjectId: string | null }
	| { to: 'project' }
	| null;

/**
 * Where Back goes: always exactly one step up the path, never further. An empty project chat
 * goes back to its project; a chat with a conversation has no Back (the path's steps take
 * you out); only an open picker over it closes.
 */
export function upOneStep(state: ZoomState): StepUp {
	if (state.pickerOpen) return { to: 'close-picker' };
	if (state.stage === 'pick') return null;
	if (state.stage === 'project') {
		return {
			to: 'start',
			revealProjectId: state.target.type === 'project' ? state.target.projectId : null
		};
	}
	if (state.hasMessages) return null;
	if (state.target.type === 'project') return { to: 'project' };
	return { to: 'start', revealProjectId: null };
}

/** What a step does when tapped. */
export type StepAction =
	/** Out to the opening screen (a new chat when this one has a conversation). */
	| { do: 'start'; revealProjectId: string | null }
	/** From one thing in a project out to the whole project: the same chat, wider. */
	| { do: 'widen' }
	/** Back to the project's "what in it" screen (an empty chat about one thing in it). */
	| { do: 'project' }
	/** Zoom into what is inside this project, over the chat. */
	| { do: 'inside' };

export type PathStep = {
	key: string;
	label: string;
	/** Absent: nothing to do (the screen you are on). */
	action?: StepAction;
	/** The step you are on. */
	here: boolean;
};

/** The path for the header: Everything › Folder › Project › one thing in it. */
export function chatPath(
	state: ZoomState,
	folder: Pick<DesktopProject, 'id' | 'name'> | null
): PathStep[] {
	const target = state.target;
	// The opening screen, or a Workspace chat (it is about everything): one step, and you are on it.
	if (state.stage === 'pick' || target.type !== 'project') {
		return [{ key: 'everything', label: 'Everything', here: true }];
	}
	const steps: PathStep[] = [
		{
			key: 'everything',
			label: 'Everything',
			action: { do: 'start', revealProjectId: target.projectId },
			here: false
		}
	];
	if (folder) {
		steps.push({
			key: 'folder',
			label: folder.name,
			action: { do: 'start', revealProjectId: target.projectId },
			here: false
		});
	}
	const onOneThing = Boolean(target.focus);
	const atPicker = state.stage === 'project';
	steps.push({
		key: 'project',
		label: target.projectName.trim() || 'Project',
		action: atPicker
			? undefined
			: onOneThing
				? state.hasMessages
					? { do: 'widen' }
					: { do: 'project' }
				: { do: 'inside' },
		here: atPicker || !onOneThing
	});
	if (onOneThing && !atPicker && target.focus) {
		steps.push({
			key: 'focus',
			label: target.focus.name.trim() || FOCUS_WORD[target.focus.kind],
			action: { do: 'inside' },
			here: true
		});
	}
	return steps;
}

/** What an empty chat is about, under the tile that brought you here. */
export function aboutChat(target: ChatTarget): { title: string; subtitle: string } {
	if (target.type === 'global') {
		return { title: 'Everything', subtitle: "All your projects, notes and what's coming up." };
	}
	const name = target.projectName.trim() || 'this project';
	if (target.focus) {
		return {
			title: target.focus.name.trim() || FOCUS_WORD[target.focus.kind],
			subtitle: `One ${FOCUS_WORD[target.focus.kind].toLowerCase()} in ${name}.`
		};
	}
	return { title: `All of ${name}`, subtitle: 'Tasks, docs, goals, everything in it.' };
}

/** The "Now about …" line where a chat widened or narrowed mid-conversation. */
export function nowAbout(target: ChatTarget): string {
	if (target.type !== 'project') return 'Now about everything';
	if (target.focus)
		return `Now about ${target.focus.name.trim() || FOCUS_WORD[target.focus.kind]}`;
	return `Now about all of ${target.projectName.trim() || 'this project'}`;
}
