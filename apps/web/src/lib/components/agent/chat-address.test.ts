// apps/web/src/lib/components/agent/chat-address.test.ts
import { describe, expect, it } from 'vitest';
import type { ProjectFocus } from '@buildos/shared-types';
import type { PlaceKind, WhereItSits } from '@buildos/shared-agent-ops/ontology/where-it-sits';
import {
	isPlaceKind,
	launchPropsForEvent,
	launchPropsForPlace,
	launchPropsForView,
	parkedChatMatchesLaunch,
	readChatAddress,
	type ChatLaunch
} from './chat-address';

const ID = 'a1000000-0000-4000-8000-000000000001';
const PROJECT_ID = 'b2000000-0000-4000-8000-000000000002';
const TASK_ID = 'c3000000-0000-4000-8000-000000000003';
const HOME = { id: PROJECT_ID, name: 'The Cadre', parent: null };
const HOME_STEP = { kind: 'project' as const, id: PROJECT_ID, title: 'The Cadre' };

function place(kind: PlaceKind, extra: Partial<WhereItSits> = {}): WhereItSits {
	return { kind, id: ID, title: 'Call Ana', homeProject: HOME, chain: [HOME_STEP], ...extra };
}

describe('launchPropsForPlace', () => {
	it('opens a project chat for a project', () => {
		expect(launchPropsForPlace(place('project', { title: 'The Cadre', chain: [] }))).toEqual({
			contextType: 'project',
			entityId: ID,
			autoInitProject: { projectId: ID, projectName: 'The Cadre', showActionSelector: false }
		});
	});

	it('opens the Everything chat for the Workspace project', () => {
		expect(
			launchPropsForPlace(place('project', { title: 'Workspace', chain: [] }), {
				isWorkspace: true
			})
		).toEqual({ contextType: 'global' });
	});

	it.each(['task', 'goal', 'plan', 'milestone', 'risk', 'requirement', 'document'] as const)(
		'opens the home project chat focused on a %s',
		(kind) => {
			expect(launchPropsForPlace(place(kind))).toEqual({
				contextType: 'global',
				initialProjectFocus: {
					focusType: kind,
					focusEntityId: ID,
					focusEntityName: 'Call Ana',
					projectId: PROJECT_ID,
					projectName: 'The Cadre'
				}
			});
		}
	);

	it('treats a folder as the document it is', () => {
		const folder = place('document', {
			title: 'SOPs & Playbooks',
			chain: [HOME_STEP, { kind: 'folder', id: TASK_ID, title: 'Operations' }]
		});
		expect(launchPropsForPlace(folder)?.initialProjectFocus).toEqual({
			focusType: 'document',
			focusEntityId: ID,
			focusEntityName: 'SOPs & Playbooks',
			projectId: PROJECT_ID,
			projectName: 'The Cadre'
		});
	});

	it('opens the linked task for an event that is time for a task', () => {
		const event = place('event', {
			title: 'Work block',
			chain: [HOME_STEP, { kind: 'task', id: TASK_ID, title: 'Call Ana' }]
		});
		expect(launchPropsForPlace(event)).toEqual({
			contextType: 'global',
			initialProjectFocus: {
				focusType: 'task',
				focusEntityId: TASK_ID,
				focusEntityName: 'Call Ana',
				projectId: PROJECT_ID,
				projectName: 'The Cadre'
			}
		});
	});

	it('opens the project chat for an event with only a project', () => {
		expect(launchPropsForPlace(place('event', { title: 'Kickoff' }))).toEqual({
			contextType: 'project',
			entityId: PROJECT_ID,
			initialDraft: 'Let\'s talk about "Kickoff" (The Cadre).'
		});
	});

	it('opens a calendar chat on the event when it has no task and no project', () => {
		expect(
			launchPropsForPlace(place('event', { title: 'Dentist', homeProject: null, chain: [] }))
		).toEqual({
			contextType: 'calendar',
			entityId: ID,
			initialDraft: 'Let\'s talk about my event "Dentist".'
		});
	});

	it('opens the chat about one person or organization', () => {
		const entry = place('knowledge_entry', { title: 'Acme', homeProject: null, chain: [] });
		expect(launchPropsForPlace(entry, { knowledgeKind: 'org' })).toEqual({
			contextType: 'global',
			initialKnowledgeFocus: { entity_id: ID, name: 'Acme', kind: 'org' }
		});
		// Without its type the entry cannot be named to the chat window.
		expect(launchPropsForPlace(entry)).toBeNull();
	});

	it('opens the brief chat for a daily brief', () => {
		const brief = place('daily_brief', {
			title: 'Daily brief for 2026-12-05',
			homeProject: null,
			chain: []
		});
		expect(launchPropsForPlace(brief)).toEqual({ contextType: 'daily_brief', entityId: ID });
	});

	it('names no chat for a work item with no home project', () => {
		expect(launchPropsForPlace(place('task', { homeProject: null, chain: [] }))).toBeNull();
	});
});

describe('launchPropsForView', () => {
	it('opens a calendar chat with no event', () => {
		expect(launchPropsForView('calendar')).toEqual({ contextType: 'calendar' });
	});

	it('opens the Everything chat', () => {
		expect(launchPropsForView('everything')).toEqual({ contextType: 'global' });
	});
});

// The wording Today has always used: these strings must not drift.
describe('launchPropsForEvent with what Today has on screen', () => {
	const base = { eventId: ID, title: 'Kickoff', timeLabel: '2:30 PM' };

	it('prefers the linked task', () => {
		const launch = launchPropsForEvent({
			...base,
			project: { id: PROJECT_ID, name: 'The Cadre' },
			linkedTask: {
				id: TASK_ID,
				title: 'Call Ana',
				projectId: PROJECT_ID,
				projectName: 'The Cadre'
			}
		});
		expect(launch.initialProjectFocus).toMatchObject({
			focusType: 'task',
			focusEntityId: TASK_ID
		});
		expect(launch.initialDraft).toBeUndefined();
	});

	it('names the time and project in a project chat', () => {
		expect(
			launchPropsForEvent({
				...base,
				project: { id: PROJECT_ID, name: 'The Cadre' },
				linkedTask: null
			})
		).toEqual({
			contextType: 'project',
			entityId: PROJECT_ID,
			initialDraft: 'Let\'s talk about "Kickoff" at 2:30 PM (The Cadre).'
		});
		expect(
			launchPropsForEvent({
				...base,
				project: { id: PROJECT_ID, name: null },
				linkedTask: null
			}).initialDraft
		).toBe('Let\'s talk about "Kickoff" at 2:30 PM.');
	});

	it('names the time in a calendar chat', () => {
		expect(
			launchPropsForEvent({ ...base, title: null, project: null, linkedTask: null })
		).toEqual({
			contextType: 'calendar',
			entityId: ID,
			initialDraft: 'Let\'s talk about my 2:30 PM event "this event".'
		});
	});
});

describe('readChatAddress', () => {
	it('reads a view, an id, and an id with its kind', () => {
		expect(readChatAddress({ view: 'calendar' })).toEqual({ view: 'calendar' });
		expect(readChatAddress({ id: ID })).toEqual({ id: ID });
		expect(readChatAddress({ id: ID, kind: 'goal' })).toEqual({ id: ID, kind: 'goal' });
	});

	it('drops a kind it does not know and keeps the id', () => {
		expect(readChatAddress({ id: ID, kind: 'folder' })).toEqual({ id: ID });
		expect(isPlaceKind('toString')).toBe(false);
	});

	it('reads anything else as no address', () => {
		expect(readChatAddress(undefined)).toBeNull();
		expect(readChatAddress({ view: 'inbox' })).toBeNull();
		expect(readChatAddress({ id: 'not-an-id' })).toBeNull();
		// A button wired as onclick={openContextChat} hands over its click event.
		expect(readChatAddress({ type: 'click', target: {} })).toBeNull();
	});
});

describe('parkedChatMatchesLaunch', () => {
	const taskFocus: ProjectFocus = {
		focusType: 'task',
		focusEntityId: TASK_ID,
		focusEntityName: 'Call Ana',
		projectId: PROJECT_ID,
		projectName: 'The Cadre'
	};
	const projectWide: ProjectFocus = {
		focusType: 'project-wide',
		focusEntityId: null,
		focusEntityName: null,
		projectId: PROJECT_ID,
		projectName: 'The Cadre'
	};
	const taskLaunch: ChatLaunch = { contextType: 'global', initialProjectFocus: taskFocus };
	const projectLaunch: ChatLaunch = { contextType: 'project', entityId: PROJECT_ID };
	const calendar: ChatLaunch = { contextType: 'calendar' };

	it('brings back the chat parked on the same item', () => {
		expect(parkedChatMatchesLaunch({ focus: taskFocus, launch: null }, taskLaunch)).toBe(true);
		expect(
			parkedChatMatchesLaunch(
				{ focus: { ...taskFocus, focusEntityId: ID }, launch: null },
				taskLaunch
			)
		).toBe(false);
		expect(parkedChatMatchesLaunch({ focus: projectWide, launch: null }, taskLaunch)).toBe(
			false
		);
	});

	it('brings back the chat parked on the same project', () => {
		expect(parkedChatMatchesLaunch({ focus: projectWide, launch: null }, projectLaunch)).toBe(
			true
		);
		expect(parkedChatMatchesLaunch({ focus: taskFocus, launch: null }, projectLaunch)).toBe(
			false
		);
		expect(
			parkedChatMatchesLaunch(
				{ focus: { ...projectWide, projectId: ID }, launch: null },
				projectLaunch
			)
		).toBe(false);
	});

	it('outside a project, brings back only a chat opened the same way', () => {
		expect(parkedChatMatchesLaunch({ focus: null, launch: calendar }, calendar)).toBe(true);
		expect(
			parkedChatMatchesLaunch({ focus: null, launch: { contextType: 'global' } }, calendar)
		).toBe(false);
		// The same calendar chat, but opened on a different event.
		expect(
			parkedChatMatchesLaunch(
				{ focus: null, launch: { contextType: 'calendar', entityId: ID } },
				calendar
			)
		).toBe(false);
		// 'general' is the Everything chat under another name.
		expect(
			parkedChatMatchesLaunch(
				{ focus: null, launch: { contextType: 'general' } },
				{ contextType: 'global' }
			)
		).toBe(true);
		// A chat about one person is not the plain Everything chat.
		expect(
			parkedChatMatchesLaunch(
				{
					focus: null,
					launch: {
						contextType: 'global',
						initialKnowledgeFocus: { entity_id: ID, name: 'Ana', kind: 'person' }
					}
				},
				{ contextType: 'global' }
			)
		).toBe(false);
	});

	it('never guesses about an earlier chat brought back from History', () => {
		expect(parkedChatMatchesLaunch({ focus: null, launch: null }, calendar)).toBe(false);
	});
});
