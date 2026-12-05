// packages/shared-types/src/project-activity.types.test.ts
import { describe, expect, it } from 'vitest';
import {
	archiveChangeBetween,
	inferProjectLogChannel,
	projectLogAuthorLabel,
	projectLogChange,
	projectLogChannelNote,
	readProjectLogChannel
} from './project-activity.types';

describe('archiveChangeBetween', () => {
	it('names an archive and a restore from archived_at flipping', () => {
		expect(archiveChangeBetween({ archived_at: null }, { archived_at: '2026-12-03' })).toBe(
			'archived'
		);
		expect(archiveChangeBetween({ archived_at: '2026-12-03' }, { archived_at: null })).toBe(
			'restored'
		);
	});

	it('says nothing when archived_at did not change or was not recorded', () => {
		expect(archiveChangeBetween({ archived_at: null }, { archived_at: null })).toBeNull();
		expect(archiveChangeBetween({ title: 'a' }, { title: 'b' })).toBeNull();
		expect(archiveChangeBetween(null, { archived_at: '2026-12-03' })).toBeNull();
	});
});

describe('projectLogChange', () => {
	it('reads the archive marker, whatever the row action', () => {
		expect(
			projectLogChange({ action: 'updated', after_data: { archive_change: 'archived' } })
		).toBe('archived');
		expect(
			projectLogChange({ action: 'deleted', after_data: { archive_change: 'archived' } })
		).toBe('archived');
		expect(
			projectLogChange({ action: 'updated', after_data: { archive_change: 'restored' } })
		).toBe('restored');
	});

	it('falls back to the row action', () => {
		expect(projectLogChange({ action: 'deleted', after_data: null })).toBe('deleted');
		expect(
			projectLogChange({ action: 'updated', after_data: { archive_change: 'oops' } })
		).toBe('updated');
		expect(projectLogChange({ action: 'created' })).toBe('created');
	});
});

describe('who a change came through', () => {
	it('trusts the stored channel over every older hint', () => {
		expect(
			inferProjectLogChannel({
				change_channel: 'buildos',
				change_source: 'agent_call',
				chat_session_id: 'chat-1'
			})
		).toBe('buildos');
		// An unrecognized stored value is ignored, not trusted.
		expect(inferProjectLogChannel({ change_channel: 'robot', change_source: 'form' })).toBe(
			'person'
		);
	});

	it('reads older rows from their ids, most specific first', () => {
		expect(inferProjectLogChannel({ change_source: 'agent_call', agent_run_id: 'run-1' })).toBe(
			'agent_run'
		);
		expect(
			inferProjectLogChannel({
				change_source: 'agent_call',
				external_agent_caller_id: 'caller-1',
				chat_session_id: 'chat-1'
			})
		).toBe('connector');
		// Auto-filing keeps the chat that triggered it and is still BuildOS's change.
		expect(
			inferProjectLogChannel({ change_source: 'link_filer', chat_session_id: 'chat-1' })
		).toBe('buildos');
		expect(
			inferProjectLogChannel({ change_source: 'agent_call', chat_session_id: 'chat-1' })
		).toBe('chat');
		expect(inferProjectLogChannel({ change_source: 'chat' })).toBe('chat');
		for (const source of ['form', 'api', 'brain_dump']) {
			expect(inferProjectLogChannel({ change_source: source })).toBe('person');
		}
	});

	it('does not guess when nothing tells', () => {
		expect(inferProjectLogChannel({ change_source: 'agent_call' })).toBeNull();
		expect(inferProjectLogChannel({})).toBeNull();
		expect(readProjectLogChannel({ change_source: 'agent_call' })).toBe('agent');
		expect(readProjectLogChannel({})).toBe('unknown');
	});

	it('uses one wording for the "through what" note', () => {
		expect(projectLogChannelNote({ change_channel: 'person' })).toBeNull();
		expect(projectLogChannelNote({ change_source: 'brain_dump' })).toBe('Brain dump');
		expect(projectLogChannelNote({ change_channel: 'chat' })).toBe('BuildOS chat');
		expect(
			projectLogChannelNote({ change_channel: 'connector' }, { agentName: 'Claude' })
		).toBe('Claude');
		expect(projectLogChannelNote({ change_channel: 'connector' })).toBe('Connected agent');
		expect(projectLogChannelNote({ change_channel: 'agent_run' })).toBe('Background run');
		expect(projectLogChannelNote({ change_channel: 'buildos' })).toBe('BuildOS');
		expect(projectLogChannelNote({ change_source: 'agent_call' })).toBe('An agent');
		expect(projectLogChannelNote({})).toBeNull();
	});

	it('reads naturally after the word via', () => {
		const via = { form: 'via' as const };
		expect(projectLogChannelNote({ change_channel: 'agent_run' }, via)).toBe(
			'a background run'
		);
		expect(projectLogChannelNote({ change_source: 'agent_call' }, via)).toBe('an agent');
		expect(projectLogChannelNote({ change_source: 'brain_dump' }, via)).toBe('brain dump');
		expect(projectLogChannelNote({ change_channel: 'chat' }, via)).toBe('BuildOS chat');
	});

	it('names the person with whatever acted for them', () => {
		expect(projectLogAuthorLabel({ change_channel: 'person' }, 'Jane')).toBe('Jane');
		expect(projectLogAuthorLabel({ change_channel: 'chat' }, 'Jane')).toBe(
			'Jane via BuildOS chat'
		);
		expect(projectLogAuthorLabel({ change_channel: 'connector' }, 'Jane', 'Claude')).toBe(
			"Jane's Claude"
		);
		expect(projectLogAuthorLabel({ change_channel: 'connector' }, 'You')).toBe(
			'Your connected agent'
		);
		expect(projectLogAuthorLabel({ change_channel: 'agent_run' }, 'Jane')).toBe(
			"Jane's background run"
		);
		expect(projectLogAuthorLabel({ change_source: 'agent_call' }, 'Jane')).toBe("Jane's agent");
		expect(projectLogAuthorLabel({ change_channel: 'buildos' }, 'Jane')).toBe('BuildOS');
		expect(projectLogAuthorLabel({ change_channel: 'person' }, null)).toBe('Someone');
	});
});
