// apps/mobile/tests/chat-zoom.test.ts
// The chat as one zoom (lib/chat/zoom.ts): folders open in place under their row, the path
// reads Everything › Folder › Project › one thing, and Back goes up exactly one step.
import type { DesktopProject } from '@buildos/api-client';
import { describe, expect, it } from 'vitest';

import { type ChatTarget, GLOBAL_TARGET } from '@/lib/chat/context';
import {
	aboutChat,
	chatPath,
	folderOf,
	folderToReveal,
	gridLines,
	nowAbout,
	openingTiles,
	upOneStep,
	type ZoomState
} from '@/lib/chat/zoom';

const project = (over: Partial<DesktopProject> & { id: string; name: string }): DesktopProject =>
	({
		kind: 'project',
		state_key: 'active',
		updated_at: '2026-10-01T00:00:00Z',
		last_touch_at: null,
		next_step_short: null,
		emoji: null,
		parent_project_id: null,
		pulse: 'moving',
		pulse_reason: '',
		bars: { docs: 0, tasks: 0 },
		mix: { overdue: 0, in_progress: 0, scheduled: 0, backlog: 0 },
		open_tasks: 0,
		document_count: 0,
		task_count: 0,
		...over
	}) as DesktopProject;

const PROJECTS = [
	project({ id: 'ws', name: 'Workspace', kind: 'workspace' }),
	project({ id: 'launch', name: 'Spring Launch', updated_at: '2026-12-03T00:00:00Z' }),
	project({ id: 'clients', name: 'Client Work', updated_at: '2026-11-01T00:00:00Z' }),
	project({
		id: 'acme',
		name: 'Acme Rebrand',
		parent_project_id: 'clients',
		updated_at: '2026-12-02T00:00:00Z'
	}),
	project({
		id: 'harbor',
		name: 'Harbor Dental',
		parent_project_id: 'clients',
		updated_at: '2026-11-20T00:00:00Z'
	}),
	project({ id: 'done', name: 'Finished', state_key: 'completed' }),
	project({ id: 'podcast', name: 'Podcast', updated_at: '2026-10-05T00:00:00Z' }),
	project({ id: 'book', name: 'Book Sprint', updated_at: '2026-10-04T00:00:00Z' }),
	project({ id: 'garage', name: 'Garage', updated_at: '2026-10-03T00:00:00Z' })
];

describe('the opening screen draws the Workspace tiles', () => {
	it('leaves out the Workspace row, finished projects and projects inside folders', () => {
		const { tiles, inside } = openingTiles(PROJECTS);
		expect(tiles.map((tile) => tile.id)).toEqual([
			'launch',
			'clients',
			'podcast',
			'book',
			'garage'
		]);
		// A folder counts the activity inside it, so Client Work sits second.
		expect(inside.get('clients')?.map((tile) => tile.id)).toEqual(['acme', 'harbor']);
		expect(inside.has('launch')).toBe(false);
	});

	it('searches every project flat, projects inside folders included', () => {
		const { tiles, parentNames, searching } = openingTiles(PROJECTS, 'har');
		expect(searching).toBe(true);
		expect(tiles.map((tile) => tile.id)).toEqual(['harbor']);
		expect(parentNames.get('harbor')).toBe('Client Work');
	});
});

describe('a folder opens in place, under its row', () => {
	const { tiles } = openingTiles(PROJECTS);

	it('puts the panel right after the row holding the folder, the other tiles where they were', () => {
		const lines = gridLines(tiles, 4, 'clients');
		expect(lines.map((line) => line.kind)).toEqual(['row', 'folder', 'row']);
		expect(lines[0]).toMatchObject({ kind: 'row' });
		expect(lines[0]!.kind === 'row' && lines[0]!.tiles.map((tile) => tile.id)).toEqual([
			'launch',
			'clients',
			'podcast',
			'book'
		]);
		expect(lines[1]).toMatchObject({ kind: 'folder', column: 1 });
		expect(lines[2]!.kind === 'row' && lines[2]!.tiles.map((tile) => tile.id)).toEqual([
			'garage'
		]);
	});

	it('closed, or a narrower grid, moves the panel with the folder', () => {
		expect(gridLines(tiles, 4, null).map((line) => line.kind)).toEqual(['row', 'row']);
		const narrow = gridLines(tiles, 1, 'clients');
		expect(narrow.map((line) => line.kind)).toEqual([
			'row',
			'row',
			'folder',
			'row',
			'row',
			'row'
		]);
		expect(narrow[2]).toMatchObject({ kind: 'folder', column: 0 });
	});

	it('coming back out of a project opens the folder it sits in', () => {
		expect(folderToReveal(PROJECTS, 'acme')).toBe('clients');
		expect(folderToReveal(PROJECTS, 'clients')).toBe('clients');
		expect(folderToReveal(PROJECTS, 'launch')).toBeNull();
		expect(folderToReveal(PROJECTS, null)).toBeNull();
		expect(folderOf(PROJECTS, 'acme')?.name).toBe('Client Work');
		expect(folderOf(PROJECTS, 'launch')).toBeNull();
	});
});

const acme: ChatTarget = { type: 'project', projectId: 'acme', projectName: 'Acme Rebrand' };
const acmeTask: ChatTarget = {
	...acme,
	focus: { kind: 'task', id: 't1', name: 'Send logo round 2' }
};
const state = (over: Partial<ZoomState>): ZoomState => ({
	stage: 'chat',
	target: acme,
	hasMessages: false,
	pickerOpen: false,
	...over
});
const folder = { id: 'clients', name: 'Client Work' };

describe('the path', () => {
	it('is one step on the opening screen and in a Workspace chat', () => {
		expect(chatPath(state({ stage: 'pick', target: GLOBAL_TARGET }), null)).toEqual([
			{ key: 'everything', label: 'Everything', here: true }
		]);
		expect(chatPath(state({ target: GLOBAL_TARGET, hasMessages: true }), null)).toHaveLength(1);
	});

	it('reads Everything › Folder › Project › the one thing, each earlier step zooming out', () => {
		const path = chatPath(state({ target: acmeTask, hasMessages: true }), folder);
		expect(path.map((step) => step.label)).toEqual([
			'Everything',
			'Client Work',
			'Acme Rebrand',
			'Send logo round 2'
		]);
		expect(path[0]!.action).toEqual({ do: 'start', revealProjectId: 'acme' });
		expect(path[1]!.action).toEqual({ do: 'start', revealProjectId: 'acme' });
		// Mid-chat, the project step widens the same chat; the step you are on opens what is inside.
		expect(path[2]!.action).toEqual({ do: 'widen' });
		expect(path[3]).toMatchObject({ here: true, action: { do: 'inside' } });
	});

	it('in an empty chat about one thing, the project step goes back to the project', () => {
		const path = chatPath(state({ target: acmeTask }), null);
		expect(path.map((step) => step.label)).toEqual([
			'Everything',
			'Acme Rebrand',
			'Send logo round 2'
		]);
		expect(path[1]!.action).toEqual({ do: 'project' });
	});

	it('on the project screen, the project is where you are', () => {
		const path = chatPath(state({ stage: 'project' }), folder);
		expect(path.at(-1)).toMatchObject({ label: 'Acme Rebrand', here: true, action: undefined });
	});
});

describe('Back goes up exactly one step', () => {
	it('from a project screen to the opening screen, showing where it sits', () => {
		expect(upOneStep(state({ stage: 'project' }))).toEqual({
			to: 'start',
			revealProjectId: 'acme'
		});
	});
	it('from an empty chat about one task to its project, not the opening screen', () => {
		expect(upOneStep(state({ target: acmeTask }))).toEqual({ to: 'project' });
		expect(upOneStep(state({ target: acme }))).toEqual({ to: 'project' });
	});
	it('from an empty Workspace chat to the opening screen', () => {
		expect(upOneStep(state({ target: GLOBAL_TARGET }))).toEqual({
			to: 'start',
			revealProjectId: null
		});
	});
	it('never empties a chat that has a conversation; only an open picker closes', () => {
		expect(upOneStep(state({ hasMessages: true }))).toBeNull();
		expect(upOneStep(state({ hasMessages: true, pickerOpen: true }))).toEqual({
			to: 'close-picker'
		});
	});
	it('has nowhere to go from the opening screen', () => {
		expect(upOneStep(state({ stage: 'pick', target: GLOBAL_TARGET }))).toBeNull();
	});
});

describe('what the chat says it is about', () => {
	it('names the whole project, one thing in it, or everything', () => {
		expect(aboutChat(acme)).toEqual({
			title: 'All of Acme Rebrand',
			subtitle: 'Tasks, docs, goals, everything in it.'
		});
		expect(aboutChat(acmeTask).subtitle).toBe('One task in Acme Rebrand.');
		expect(aboutChat(GLOBAL_TARGET).title).toBe('Everything');
		expect(nowAbout(acme)).toBe('Now about all of Acme Rebrand');
		expect(nowAbout(acmeTask)).toBe('Now about Send logo round 2');
	});
});
