const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const load = require('node:module').createRequire(
	resolve(__dirname, '../../../apps/worker/package.json')
);
const { world } = require('./world.cjs');
const fresh = () =>
	world(
		{
			onto_tasks: [],
			onto_projects: [{ id: 'project' }],
			onto_documents: [],
			onto_edges: [],
			onto_events: []
		},
		load
	);

test('an estimate update reconciles legacy text, keeps the prerequisite and omits routing fields', () => {
	const db = fresh();
	const row = { projectId: 'project' };
	const description = 'Allow 90 minutes. Depends on permit.';
	const { task_id } = db.execute(
		'create_onto_task',
		{
			project_id: 'project',
			title: 'Cabinets',
			description,
			props: { duration_minutes: 90, description, keep: true }
		},
		row
	);
	const { task } = db.execute(
		'update_onto_task',
		{ task_id, calendar_sync: 'none', props: { duration_minutes: 120 } },
		row
	);
	assert.equal(task.description, 'Allow 120 minutes. Depends on permit.');
	assert.deepEqual(task.props, {
		duration_minutes: 120,
		description: task.description,
		keep: true
	});
	assert(!Object.hasOwn(task, 'calendar_sync'));
});

test('append preview matches execution and preserves a prior edit', async () => {
	const db = fresh(),
		row = { projectId: 'project' };
	const { document_id } = db.execute(
		'create_onto_document',
		{ project_id: 'project', title: 'Draft', content: 'Original' },
		row
	);
	const args = { document_id, content: 'Log entry', update_strategy: 'append' };
	const p = await db.preview({ args, baseContent: 'Updated' });
	assert.equal(p.next_content, 'Updated\n\nLog entry');
	assert.equal(p.preview.lines_removed, 0);
	assert(p.preview.changed_lines.includes('+ Log entry'));
	db.execute(
		'update_onto_document',
		{ document_id, edits: [{ old_text: 'Original', new_text: 'Updated' }] },
		row
	);
	assert.equal(db.execute('update_onto_document', args, row).document.content, p.next_content);
});

test('the reduced provider message carries local times, both calendar sources and the free status', () => {
	const { buildToolPayloadForModel } = load(
		'../../packages/agentic-chat-runtime/src/loop/tool-payload-compaction.ts'
	);
	const result = fresh().execute(
		'list_calendar_events',
		{
			calendar_scope: 'user',
			time_min: '2026-09-14T09:00:00-04:00',
			time_max: '2026-09-14T17:00:00-04:00',
			timezone: 'America/New_York'
		},
		{}
	);
	const tool = {
		id: 'read',
		type: 'function',
		function: { name: 'list_calendar_events', arguments: '{}' }
	};
	const payload = buildToolPayloadForModel(
		tool,
		{ tool_call_id: 'read', success: true, result },
		() => ({ args: {} })
	);
	assert.equal(payload.events[0][0], '2026-09-14');
	assert.equal(payload.events[0][6].busy, false);
	assert.equal(payload.events[1][0], '2026-09-14 09:30');
	assert.equal(Object.keys(payload.calendars).length, 2);
});

test('unsupported tools never fall through to a remote service', () => {
	const row = { unsupported: [] };
	assert.throws(() => fresh().execute('web_search', {}, row), /Unsupported fixture tool/);
	assert.deepEqual(row.unsupported, ['web_search']);
});

test('link audit checks spaced destinations and optional titles against exact synthetic ownership', () => {
	const { links } = require('./compare.cjs');
	const task = '/projects/house/tasks/cabinets';
	const wrong = '/projects/other/tasks/cabinets';
	const answer = [
		`[Task]( ${task} "Cabinets")`,
		`[Also task]( https://build-os.com${wrong} )`,
		`[Task](${task}#details)`,
		'`[example](' + wrong + ')`',
		'![image](' + wrong + ')',
		'[external](https://example.com' + wrong + ')'
	].join('\n');
	assert.deepEqual(
		links({
			answer,
			tables: {
				onto_projects: [{ id: 'house' }],
				onto_tasks: [{ id: 'cabinets', project_id: 'house' }],
				onto_documents: []
			}
		}),
		{ hrefs: [task, wrong, task], missing: [wrong] }
	);
});

test('the calendar fixture uses production slot math and respects both buffers', () => {
	const args = {
		calendar_scope: 'user',
		time_min: '2026-09-14T09:00:00-04:00',
		time_max: '2026-09-14T17:00:00-04:00',
		timezone: 'America/New_York',
		slot_minutes: 30,
		buffer_minutes: 15
	};
	const db = fresh();
	const { slot_suggestions, events } = db.execute('list_calendar_events', args, {});
	const slots = slot_suggestions.slots;
	assert(slots.length >= 3);
	let previousEnd = Date.parse(args.time_min);
	for (const slot of slots) {
		const start = Date.parse(slot.start),
			end = Date.parse(slot.end);
		assert(start >= previousEnd && end <= Date.parse(args.time_max));
		assert.equal(end - start, 30 * 60000);
		for (const busy of events.filter((e) => e.event.transparency !== 'transparent')) {
			assert(
				start >= Date.parse(busy.end_at) + 15 * 60000 ||
					end <= Date.parse(busy.start_at) - 15 * 60000
			);
		}
		previousEnd = end;
	}
});
