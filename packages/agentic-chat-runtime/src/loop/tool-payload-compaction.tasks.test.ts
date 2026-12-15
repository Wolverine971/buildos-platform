// packages/agentic-chat-runtime/src/loop/tool-payload-compaction.tasks.test.ts
//
// What the model is shown after it saves a task.
// Production battery 2026-12-14: the model was shown the stored row and repeated it to
// the user: "state `todo`", "`calendar_sync` was skipped", "props.duration_minutes".
import { describe, expect, it } from 'vitest';
import type { ChatToolCall, ChatToolResult } from '@buildos/shared-types';
import { buildToolPayloadForModel } from './tool-payload-compaction';

const call = (name: string): ChatToolCall => ({
	id: `call:${name}`,
	type: 'function',
	function: { name, arguments: '{}' }
});
const result = (value: unknown): ChatToolResult => ({
	tool_call_id: 'call',
	success: true,
	result: value
});
const shown = (name: string, value: unknown) =>
	buildToolPayloadForModel(call(name), result(value), () => ({ args: {} })) as Record<
		string,
		any
	>;

const TASK_ID = '00000000-0000-4000-8000-000000000001';
const PROJECT_ID = '00000000-0000-4000-8000-000000000002';

/** The create receipt of case 2 in that battery, with the ids replaced. */
const created = {
	calendar_sync: 'skipped',
	message: 'Task created successfully.',
	requires_user_action: false,
	task: {
		archived_at: null,
		assignees: [],
		completed_at: null,
		created_at: '2026-12-14T19:13:54.47817+00:00',
		created_by: '00000000-0000-4000-8000-000000000003',
		deleted_at: null,
		description: null,
		due_at: '2026-09-16T03:59:59+00:00',
		due_date: '2026-09-15',
		facet_scale: null,
		id: TASK_ID,
		priority: 2,
		project_id: PROJECT_ID,
		props: { duration_minutes: 60 },
		start_at: null,
		start_date: null,
		state_key: 'todo',
		title: 'QA — Confirm permit requirements',
		type_key: 'task.default',
		updated_at: '2026-12-14T19:13:54.47817+00:00'
	}
};

describe('a saved task, as the model sees it', () => {
	it('puts the app’s words beside the stored values and drops empty bookkeeping', () => {
		const payload = shown('create_onto_task', created);
		expect(payload.task).toEqual({
			due_at: '2026-09-16T03:59:59+00:00',
			due_date: '2026-09-15',
			id: TASK_ID,
			priority: 2,
			priority_label: 'High',
			project_id: PROJECT_ID,
			props: { duration_minutes: 60 },
			estimate_label: '1 hr',
			state_key: 'todo',
			state_label: 'To do',
			title: 'QA — Confirm permit requirements',
			type_key: 'task.default',
			updated_at: '2026-12-14T19:13:54.47817+00:00'
		});
		// The values a later call is written in are all still there.
		expect(payload.task).toMatchObject({ id: TASK_ID, state_key: 'todo', priority: 2 });
		expect(payload.message).toBe('Task created successfully.');
	});

	it('says what happened on the calendar in words, not as a setting', () => {
		const payload = shown('create_onto_task', created);
		expect(payload.calendar).toBe('No calendar event was created or changed.');
		expect(JSON.stringify(payload)).not.toContain('calendar_sync');
		expect(
			shown('update_onto_task', { ...created, calendar_sync: 'unchanged' }).calendar
		).toBe('The calendar was not changed.');
	});

	it('leaves a real calendar outcome exactly as the server reported it', () => {
		const synced = {
			...created,
			calendar_sync: 'synced',
			calendar_events: [{ id: 'event-1', start_at: '2026-09-15T14:00:00-04:00' }]
		};
		const payload = shown('update_onto_task', synced);
		expect(payload.calendar_sync).toBe('synced');
		expect(payload.calendar_events).toEqual(synced.calendar_events);
		expect(payload.calendar).toBeUndefined();
	});

	it('keeps an update’s list of changed fields and drops the copied description', () => {
		const description = 'Allow 120 minutes. Depends on QA — Confirm permit requirements.';
		const payload = shown('update_onto_task', {
			calendar_sync: 'skipped',
			field_changes: [
				{ field: 'description', before: description.replace('120', '90'), after: description }
			],
			task: {
				...created.task,
				description,
				props: { description, duration_minutes: 120 }
			}
		});
		expect(payload.field_changes).toHaveLength(1);
		expect(payload.task.description).toBe(description);
		expect(payload.task.props).toEqual({ duration_minutes: 120 });
		expect(payload.task.estimate_label).toBe('2 hr');
	});

	it('passes through a result that carries no task', () => {
		expect(shown('update_onto_task', { ok: false, message: 'Task not found.' })).toMatchObject({
			ok: false,
			message: 'Task not found.'
		});
	});
});
