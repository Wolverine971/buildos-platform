// packages/agentic-chat-runtime/src/working-set/working-set.test.ts
import { describe, expect, it } from 'vitest';
import { buildContextFinderEntities, type ContextFinderEntity } from '../context-finder/packets';
import {
	CARRY_IDLE_TURNS,
	CARRY_MAX_CHARS,
	buildTurnWorkingSet,
	buildTurnWorkingSetV1,
	buildWorkingSet,
	carriedBlock,
	carriedText,
	planChatCarry,
	planRehydrate,
	planTurnCarry,
	readTurnWorkingSet,
	readTurnWorkingSetV1,
	renderChatCarry,
	renderTurnCarry,
	type CarryItem,
	type ReadTrace,
	type TurnWorkingSetV2
} from './working-set';

const item = (over: Partial<CarryItem> = {}): CarryItem => ({
	id: 'd1',
	kind: 'document',
	title: 'Worklist',
	anchors: ['group-1'],
	headings: ['Group 1'],
	version: 'v1',
	chars: 600,
	idle: 0,
	...over
});
const read = (over: Partial<ReadTrace> = {}): ReadTrace => ({
	...item(),
	whole: false,
	docChars: 9000,
	...over
});
const entity = (id: string, version: string, kind = 'document') =>
	({
		id,
		kind,
		version,
		title: id,
		sections: [],
		fullText: ''
	}) as unknown as ContextFinderEntity;

const empty = {
	carriedIn: [],
	reads: [],
	used: new Set<string>(),
	keep: null,
	related: [],
	previousScanned: []
};

describe('working set', () => {
	it('carries what the turn used and notes the rest as scanned', () => {
		const set = buildWorkingSet({
			...empty,
			reads: [
				read(),
				read({ id: 't9', kind: 'task', title: 'Cutlass', anchors: [], headings: [] })
			],
			used: new Set(['d1'])
		});
		expect(set.carry.map((entry) => entry.id)).toEqual(['d1']);
		expect(set.scanned).toEqual([{ id: 't9', kind: 'task', title: 'Cutlass' }]);
	});

	it('fades carried items nobody used, then drops them to the note', () => {
		let carriedIn = [item()];
		for (let turn = 1; turn < CARRY_IDLE_TURNS; turn++) {
			carriedIn = buildWorkingSet({ ...empty, carriedIn }).carry;
			expect(carriedIn[0]?.idle).toBe(turn);
		}
		const faded = buildWorkingSet({ ...empty, carriedIn });
		expect(faded.carry).toEqual([]);
		expect(faded.scanned.map((entry) => entry.id)).toEqual(['d1']);
	});

	it("doesn't carry a long document read whole", () => {
		const set = buildWorkingSet({
			...empty,
			reads: [read({ anchors: [], headings: [], whole: true, chars: 9000 })],
			used: new Set(['d1'])
		});
		expect(set.carry).toEqual([]);
	});

	it('keeps carried text under the budget; the overflow becomes a note', () => {
		const big = (id: string) =>
			read({ id, chars: Math.ceil(CARRY_MAX_CHARS * 0.6), anchors: [id], headings: [id] });
		const set = buildWorkingSet({
			...empty,
			reads: [big('a'), big('b')],
			used: new Set(['a', 'b'])
		});
		expect(set.carry).toHaveLength(1);
		expect(set.scannedCount).toBe(1);
	});
});

describe('loading the carry next turn', () => {
	it('loads unchanged items, flags edited ones, and drops ids not in this project', () => {
		const byId = new Map([
			['d1', entity('d1', 'v1')],
			['d2', entity('d2', 'v3')]
		]);
		const plan = planRehydrate(
			[item(), item({ id: 'd2', version: 'v2' }), item({ id: 'forged' })],
			byId
		);
		expect(plan.load.map(({ item: entry }) => entry.id)).toEqual(['d1']);
		expect(plan.changed.map(({ item: entry }) => entry.id)).toEqual(['d2']);
		expect(plan.gone.map((entry) => entry.id)).toEqual(['forged']);
	});

	it('writes the carried block the next prompt starts with', () => {
		const block = carriedBlock({
			loaded: [{ item: item(), ref: 'd1', text: 'Ship Griffin by Monday.' }],
			changed: [],
			over: [],
			scanned: [{ ref: 't9', title: 'Cutlass' }],
			scannedCount: 3
		});
		expect(block).toContain("don't read these sections again");
		expect(block).toContain('↺ d1 · Worklist › Group 1');
		expect(block).toContain('Ship Griffin by Monday.');
		expect(block).toContain('t9 Cutlass (+2 more)');
		expect(
			carriedBlock({ loaded: [], changed: [], over: [], scanned: [], scannedCount: 0 })
		).toBe('');
	});
});

describe('a finished real-chat turn', () => {
	const P = 'p-wayne';
	const exec = (toolName: string, args: unknown, payload: unknown, success = true) => ({
		toolName,
		arguments: JSON.stringify(args),
		result: { tool_call_id: 'x', success, result: payload },
		success
	});

	it('carries the sections it read and the records it opened or changed, in its project', () => {
		const set = buildTurnWorkingSetV1({
			projectId: P,
			executions: [
				exec(
					'read_document_section',
					{ document_id: 'd1', anchors: ['group-1'] },
					{
						document_id: 'd1',
						project_id: P,
						title: 'Worklist',
						sections: [{ anchor: 'group-1', heading: 'Group 1', chars: 640 }],
						text: '…'
					}
				),
				exec(
					'get_onto_task_details',
					{ task_id: 't1' },
					{ task: { id: 't1', title: 'Griffin pitch', project_id: P, updated_at: 'v7' } }
				),
				exec(
					'update_onto_goal',
					{ goal_id: 'g1' },
					{ goal: { id: 'g1', name: 'Q4 plan', project_id: P } }
				),
				exec(
					'get_onto_task_details',
					{ task_id: 'other' },
					{ task: { id: 'other', title: 'Elsewhere', project_id: 'p-9takes' } }
				),
				exec('search_onto_tasks', { query: 'x' }, { tasks: [{ id: 't5', project_id: P }] }),
				exec('get_onto_task_details', { task_id: 't9' }, { error: 'boom' }, false)
			]
		});
		expect(set?.carry.map((item) => [item.id, item.kind, item.headings])).toEqual([
			['d1', 'document', ['Group 1']],
			['t1', 'task', []],
			['g1', 'goal', []]
		]);
		// Carried text reloads from the current index, so no version is kept.
		expect(set?.carry.find((item) => item.id === 't1')?.version).toBeNull();
	});

	// Shapes copied from a live turn (2026-11-06): asking for a section and one nested inside it
	// comes back as a single section; two separate sections come back as `sections[]`.
	it('reads every shape the section tool answers in', () => {
		const single = exec(
			'read_document_section',
			{ document_id: 'd1', anchors: ['revised-scan', 'freshly-inspected-leads'] },
			{
				document_id: 'd1',
				project_id: P,
				title: 'Graphics cards',
				found: true,
				anchor: 'revised-scan',
				heading: 'Revised scan',
				level: 1,
				content: '# Revised scan…',
				offset: 0,
				total_chars: 3841,
				truncated: false
			}
		);
		const several = exec(
			'read_document_section',
			{ document_id: 'd2', anchors: ['leads', 'gaps'] },
			{
				document_id: 'd2',
				project_id: P,
				title: 'Lawn edger',
				found: true,
				sections: [
					{ anchor: 'leads', heading: 'Leads', level: 2, chars: 900 },
					{ anchor: 'gaps', heading: 'Gaps', level: 2, chars: 300 }
				],
				content: '…',
				offset: 0,
				total_chars: 1202,
				truncated: false
			}
		);
		const body = exec(
			'read_document_section',
			{ document_id: 'd3' },
			{
				document_id: 'd3',
				project_id: P,
				title: 'Short note',
				found: true,
				content: 'Call the seller Friday.',
				offset: 0,
				total_chars: 23,
				truncated: false
			}
		);
		const set = buildTurnWorkingSetV1({ projectId: P, executions: [single, several, body] });
		expect(set?.carry.map((entry) => [entry.id, entry.anchors, entry.chars])).toEqual([
			['d1', ['revised-scan'], 3841],
			['d2', ['leads', 'gaps'], 1200],
			['d3', [], 23]
		]);
	});

	it('stores nothing for a turn that only searched', () => {
		expect(
			buildTurnWorkingSetV1({
				projectId: P,
				executions: [exec('search_onto_tasks', { query: 'x' }, { tasks: [] })]
			})
		).toBeNull();
	});

	it('reads back only a well-formed set for the same project', () => {
		const stored = buildTurnWorkingSetV1({
			projectId: P,
			executions: [
				exec(
					'get_onto_task_details',
					{},
					{ task: { id: 't1', title: 'Griffin', project_id: P } }
				)
			]
		});
		expect(readTurnWorkingSetV1(JSON.parse(JSON.stringify(stored)), P)?.carry[0]?.id).toBe(
			't1'
		);
		expect(readTurnWorkingSetV1(stored, 'p-other')).toBeNull();
		expect(readTurnWorkingSetV1({ version: 2 }, P)).toBeNull();
	});
});

describe('the next real-chat turn reloads the carry', () => {
	const P = '00000000-0000-4000-8000-000000000099';
	const DOC = '00000000-0000-4000-8000-000000000001';
	const TASK = '00000000-0000-4000-8000-000000000004';
	const entities = buildContextFinderEntities({
		project: { id: P, name: 'School launch', description: '' },
		documents: [
			{
				id: DOC,
				title: 'Questions for Mom',
				type_key: 'document.knowledge',
				content: [
					'# Questions for Mom',
					'## Funding & Operations',
					'Budget is $300K.',
					'## Team & Support',
					'Board: grandmother, pastor.'
				].join('\n')
			}
		],
		tasks: [
			{
				id: TASK,
				title: 'Call the pastor',
				state_key: 'todo',
				description: 'Ask about Sunday.'
			}
		],
		goals: [],
		plans: [],
		milestones: [],
		risks: []
	} as never);
	const funding = entities
		.find((entity) => entity.id === DOC)!
		.sections.find((section) => section.heading.startsWith('Funding'))!.anchor!;

	it('loads carried sections and records by id, titles from the index, ids it lost dropped', () => {
		const set = {
			version: 1 as const,
			project_id: P,
			carry: [
				item({
					id: DOC,
					title: 'forged title',
					anchors: [funding, 'not-a-section'],
					version: null
				}),
				item({ id: TASK, kind: 'task', anchors: [], headings: [], version: null }),
				item({ id: 'gone', version: null })
			],
			scanned: [],
			scanned_count: 0
		};
		const { plan } = planTurnCarry({ set, entities });
		expect(plan.gone.map((entry) => entry.id)).toEqual(['gone']);
		const out = renderTurnCarry({ set, plan, entities });
		expect(out.block).toContain(`↺ document ${DOC} · Questions for Mom › Funding & Operations`);
		expect(out.block).toContain('Budget is $300K.');
		expect(out.block).not.toContain('Board: grandmother');
		expect(out.block).not.toContain('forged title');
		expect(out.block).toContain(`↺ task ${TASK}`);
		expect(out.loaded.map((entry) => entry.id)).toEqual([DOC, TASK]);
		expect(out.carryIn.carry.map((entry) => entry.id)).toEqual([DOC, TASK]);
	});

	it('keeps a carried document whose text did not load, as a pointer to read', () => {
		const set = {
			version: 1 as const,
			project_id: P,
			carry: [
				item({ id: DOC, anchors: [funding], headings: [], version: null }),
				item({ id: TASK, kind: 'task', anchors: [], headings: [], version: null })
			],
			scanned: [],
			scanned_count: 0
		};
		const { plan } = planTurnCarry({ set, entities });
		// The document read failed: the entity arrives without its text.
		const unloaded = entities.map((entity) =>
			entity.id === DOC ? { ...entity, textLoaded: false, fullText: '' } : entity
		);
		const out = renderTurnCarry({ set, plan, entities: unloaded });
		expect(out.loaded.map((entry) => entry.id)).toEqual([TASK]);
		// Not loaded, but named for the agent and still in the set the finalizer fades.
		expect(out.block).toContain('Looked at before, not loaded (read one if you need it)');
		expect(out.block).toContain(`document ${DOC} Questions for Mom › Funding & Operations`);
		expect(out.carryIn.carry.map((entry) => entry.id)).toEqual([TASK, DOC]);
		expect(out.notes).toEqual({ changed: 0, notLoaded: 1 });
	});

	it('sends a section once when it sits inside another carried section', () => {
		const doc = entities.find((entity) => entity.id === DOC)!;
		const top = doc.sections.find((section) => section.level === 1)!.anchor!;
		const text = carriedText(item({ id: DOC, anchors: [top, funding] }), doc);
		expect(text.match(/Budget is \$300K/g)).toHaveLength(1);
	});

	it('keeps this turn’s sections when adding the carried ones would overflow', () => {
		const set = buildTurnWorkingSetV1({
			projectId: P,
			executions: [
				{
					toolName: 'read_document_section',
					arguments: '{}',
					result: {
						result: {
							document_id: DOC,
							project_id: P,
							title: 'Questions for Mom',
							found: true,
							anchor: funding,
							heading: 'Funding & Operations',
							content: '…',
							total_chars: 5000
						}
					},
					success: true
				}
			],
			carriedIn: [item({ id: DOC, anchors: ['team'], chars: 7000, version: null })]
		});
		expect(set?.carry.map((entry) => entry.anchors)).toEqual([[funding]]);
	});

	it('drops a carried document whose sections are gone instead of loading all of it', () => {
		const set = {
			version: 1 as const,
			project_id: P,
			carry: [item({ id: DOC, anchors: ['renamed-away'], version: null })],
			scanned: [],
			scanned_count: 0
		};
		const { plan, textIds } = planTurnCarry({ set, entities });
		expect(plan.load).toEqual([]);
		expect(plan.gone.map((entry) => entry.id)).toEqual([DOC]);
		expect(textIds).toEqual([]);
	});

	it('fades carried items the next turn did not touch, and keeps them while in use', () => {
		const carriedIn = [
			item({ id: TASK, kind: 'task', anchors: [], headings: [], version: null })
		];
		const untouched = buildTurnWorkingSetV1({ projectId: P, executions: [], carriedIn });
		expect(untouched?.carry[0]?.idle).toBe(1);
		const reread = buildTurnWorkingSetV1({
			projectId: P,
			executions: [
				{
					toolName: 'update_onto_task',
					arguments: '{}',
					result: {
						result: { task: { id: TASK, title: 'Call the pastor', project_id: P } }
					},
					success: true
				}
			],
			carriedIn
		});
		expect(reread?.carry[0]?.idle).toBe(0);
	});
});

// 2026-12-05: the carry belongs to the chat. Each item names its own project, so a chat that
// looks at two projects, an Everything chat, and a chat that moved all keep their set.
describe('a finished chat turn, in any chat kind (v2)', () => {
	const A = 'p-wayne';
	const B = 'p-9takes';
	const exec = (toolName: string, payload: unknown, success = true) => ({
		toolName,
		arguments: '{}',
		result: { tool_call_id: 'x', success, result: payload },
		success
	});
	const taskIn = (id: string, projectId?: string) =>
		exec('get_onto_task_details', {
			task: { id, title: `Task ${id}`, ...(projectId ? { project_id: projectId } : {}) }
		});

	it('carries a task the turn opened in another project, under that project', () => {
		const set = buildTurnWorkingSet({
			projectId: A,
			executions: [
				taskIn('t-a', A),
				taskIn('t-b', B),
				exec('read_document_section', {
					document_id: 'd-b',
					project_id: B,
					title: 'Launch notes',
					found: true,
					anchor: 'pricing',
					heading: 'Pricing',
					total_chars: 900
				})
			]
		});
		expect(set?.version).toBe(2);
		expect(set?.carry.map((entry) => [entry.id, entry.project_id])).toEqual([
			['t-a', A],
			['t-b', B],
			['d-b', B]
		]);
		// The one-project builder still leaves the other project out, as it always did.
		expect(
			buildTurnWorkingSetV1({
				projectId: A,
				executions: [taskIn('t-a', A), taskIn('t-b', B)]
			})?.carry.map((entry) => entry.id)
		).toEqual(['t-a']);
	});

	it('gives a row that names no project to the chat’s own project, and never guesses one', () => {
		expect(
			buildTurnWorkingSet({ projectId: A, executions: [taskIn('t-bare')] })?.carry.map(
				(entry) => [entry.id, entry.project_id]
			)
		).toEqual([['t-bare', A]]);
		// An Everything chat has no project of its own: the row is left out.
		expect(buildTurnWorkingSet({ projectId: null, executions: [taskIn('t-bare')] })).toBeNull();
		// A section read always says where its document is; without that it is not kept.
		expect(
			buildTurnWorkingSet({
				projectId: A,
				executions: [
					exec('read_document_section', {
						document_id: 'd1',
						title: 'No project',
						found: true,
						anchor: 'a',
						heading: 'A',
						total_chars: 10
					})
				]
			})
		).toBeNull();
	});

	it('writes a set for an Everything chat from the projects its records name', () => {
		const set = buildTurnWorkingSet({
			projectId: null,
			executions: [
				taskIn('t-a', A),
				taskIn('t-b', B),
				exec('search_onto_tasks', { tasks: [] })
			]
		});
		expect(set?.carry.map((entry) => entry.project_id)).toEqual([A, B]);
		expect(readTurnWorkingSet(JSON.parse(JSON.stringify(set)))).toEqual(set);
	});

	it('fades items across projects by the same rule, and keeps each one’s project', () => {
		const first = buildTurnWorkingSet({ projectId: A, executions: [taskIn('t-b', B)] })!;
		const second = buildTurnWorkingSet({
			projectId: A,
			executions: [taskIn('t-a', A)],
			carriedIn: first.carry,
			previousScanned: first.scanned
		})!;
		expect(second.carry.map((entry) => [entry.id, entry.project_id, entry.idle])).toEqual([
			['t-a', A, 0],
			['t-b', B, 1]
		]);
		// Unused for CARRY_IDLE_TURNS turns: no longer carried in full, still named, still B's.
		const third = buildTurnWorkingSet({
			projectId: A,
			executions: [],
			carriedIn: second.carry.filter((entry) => entry.id === 't-b'),
			previousScanned: second.scanned
		})!;
		expect(third.carry).toEqual([]);
		expect(third.scanned).toEqual([
			{ id: 't-b', kind: 'task', title: 'Task t-b', project_id: B }
		]);
	});

	it('keeps the same caps as before: 12 items and one text budget for the whole chat', () => {
		const many = buildTurnWorkingSet({
			projectId: null,
			executions: Array.from({ length: 20 }, (_, i) => taskIn(`t${i}`, i % 2 ? A : B))
		})!;
		expect(many.carry).toHaveLength(12);
		const total = many.carry.reduce((sum, entry) => sum + entry.chars, 0);
		expect(total).toBeLessThanOrEqual(CARRY_MAX_CHARS);
	});
});

describe('reading a stored set of either shape', () => {
	const v1 = {
		version: 1,
		project_id: 'p-wayne',
		carry: [item({ id: 't1', kind: 'task', anchors: [], headings: [], version: null })],
		scanned: [{ id: 'd9', kind: 'document', title: 'Seen' }],
		scanned_count: 4
	};

	it('reads a v1 set as v2, giving its one project to every item', () => {
		const set = readTurnWorkingSet(JSON.parse(JSON.stringify(v1)));
		expect(set).toEqual({
			version: 2,
			carry: [{ ...v1.carry[0], project_id: 'p-wayne' }],
			scanned: [{ id: 'd9', kind: 'document', title: 'Seen', project_id: 'p-wayne' }],
			scanned_count: 4
		});
		// The old reader is unchanged: same project only, no project on the items.
		expect(readTurnWorkingSetV1(v1, 'p-wayne')?.carry[0]).not.toHaveProperty('project_id');
		expect(readTurnWorkingSetV1(v1, 'p-other')).toBeNull();
	});

	it('returns null for a malformed set and drops malformed items', () => {
		for (const bad of [
			null,
			undefined,
			'text',
			[],
			{},
			{ version: 3, carry: [], scanned: [] },
			{ version: 1, carry: [], scanned: [] },
			{ version: 1, project_id: '  ', carry: [], scanned: [] }
		])
			expect(readTurnWorkingSet(bad)).toBeNull();
		const set = readTurnWorkingSet({
			version: 2,
			carry: [
				{ id: 't1', kind: 'task', title: 'Kept', project_id: 'p-a', chars: -5, idle: 'x' },
				{ id: 't2', kind: 'task', title: 'No project' },
				{ id: 't3', kind: 'spaceship', title: 'Wrong kind', project_id: 'p-a' },
				{ kind: 'task', title: 'No id', project_id: 'p-a' },
				{ id: 't1', kind: 'task', title: 'Listed twice', project_id: 'p-b' },
				'junk'
			],
			scanned: [
				{ id: 't1', kind: 'task', title: 'Already carried', project_id: 'p-a' },
				{ id: 'd1', kind: 'document', title: 'Seen', project_id: 'p-b' },
				{ id: 'd2', kind: 'document', title: 'No project' }
			],
			scanned_count: 'many'
		});
		expect(set?.carry.map((entry) => [entry.id, entry.project_id, entry.idle])).toEqual([
			['t1', 'p-a', 0]
		]);
		expect(set?.carry[0]?.chars).toBeGreaterThan(0);
		expect(set?.scanned.map((entry) => entry.id)).toEqual(['d1']);
		expect(set?.scanned_count).toBe(2);
		// Never more than 12 carried items, whatever was stored.
		const big = readTurnWorkingSet({
			version: 2,
			carry: Array.from({ length: 40 }, (_, i) => ({
				id: `t${i}`,
				kind: 'task',
				title: 'x',
				project_id: 'p-a'
			})),
			scanned: []
		});
		expect(big?.carry).toHaveLength(12);
	});
});

describe('the next turn reloads a chat’s carry from several projects (v2)', () => {
	const A = '00000000-0000-4000-8000-0000000000a0';
	const B = '00000000-0000-4000-8000-0000000000b0';
	const DOC_A = '00000000-0000-4000-8000-0000000000a1';
	const TASK_A = '00000000-0000-4000-8000-0000000000a2';
	const TASK_B = '00000000-0000-4000-8000-0000000000b1';
	const SEEN_B = '00000000-0000-4000-8000-0000000000b2';
	const project = (id: string, name: string, rows: Record<string, unknown>) =>
		buildContextFinderEntities({
			project: { id, name, description: '' },
			documents: [],
			tasks: [],
			goals: [],
			plans: [],
			milestones: [],
			risks: [],
			...rows
		} as never);
	const inA = project(A, 'School launch', {
		documents: [
			{
				id: DOC_A,
				title: 'Questions for Mom',
				type_key: 'document.knowledge',
				content: '# Questions for Mom\n## Funding\nBudget is $300K.'
			}
		],
		tasks: [{ id: TASK_A, title: 'Call the pastor', state_key: 'todo' }]
	});
	const inB = project(B, 'Lease hunt', {
		tasks: [
			{ id: TASK_B, title: 'Call the landlord', state_key: 'todo', description: 'Ask rent.' },
			{ id: SEEN_B, title: 'Tour the site', state_key: 'todo' }
		]
	});
	const funding = inA
		.find((entity) => entity.id === DOC_A)!
		.sections.find((section) => section.heading === 'Funding')!.anchor!;
	const task = (id: string, projectId: string, over: Partial<CarryItem> = {}) => ({
		...item({ id, kind: 'task', anchors: [], headings: [], version: null, ...over }),
		project_id: projectId
	});
	const set: TurnWorkingSetV2 = {
		version: 2,
		carry: [
			{ ...item({ id: DOC_A, anchors: [funding], version: null }), project_id: A },
			task(TASK_B, B, { title: 'stale title' })
		],
		scanned: [{ id: SEEN_B, kind: 'task', title: 'stale', project_id: B }],
		scanned_count: 1
	};
	const names = new Map([
		[A, 'School launch'],
		[B, 'Lease hunt']
	]);
	const both = new Map([
		[A, inA],
		[B, inB]
	]);

	it('shows the other project’s task with that project’s name, in a project A chat', () => {
		const { plan } = planChatCarry({ set, entities: both });
		const out = renderChatCarry({
			set,
			plan,
			entities: both,
			projectId: A,
			projectNames: names
		});
		// The chat's own record reads exactly as it always has: no project on its line.
		expect(out.block).toContain(`--- ↺ document ${DOC_A} · Questions for Mom › Funding\n`);
		expect(out.block).toContain(
			`--- ↺ task ${TASK_B} · task Call the landlord · from project "Lease hunt" (project_id ${B})\n`
		);
		expect(out.block).toContain('Ask rent.');
		expect(out.block).not.toContain('stale');
		expect(out.block).toContain(`task ${SEEN_B} Tour the site (from "Lease hunt")`);
		expect(out.carryIn).toMatchObject({ version: 2, scanned_count: 1 });
		expect(out.carryIn.carry.map((entry) => [entry.id, entry.project_id])).toEqual([
			[DOC_A, A],
			[TASK_B, B]
		]);
		expect(out.carryIn.scanned).toEqual([
			{ kind: 'task', id: SEEN_B, title: 'Tour the site', project_id: B }
		]);
	});

	it('names every record’s project in a chat that has none of its own', () => {
		const { plan } = planChatCarry({ set, entities: both });
		const out = renderChatCarry({
			set,
			plan,
			entities: both,
			projectId: null,
			projectNames: names
		});
		expect(out.block).toContain(`· from project "School launch" (project_id ${A})`);
		expect(out.block).toContain(`· from project "Lease hunt" (project_id ${B})`);
	});

	it('writes the same block as before for a set that never left its project', () => {
		const own: TurnWorkingSetV2 = {
			version: 2,
			carry: [
				{ ...item({ id: DOC_A, anchors: [funding], version: null }), project_id: A },
				task(TASK_A, A)
			],
			scanned: [],
			scanned_count: 0
		};
		const v1 = {
			version: 1 as const,
			project_id: A,
			carry: own.carry,
			scanned: [],
			scanned_count: 0
		};
		const before = renderTurnCarry({
			set: v1,
			plan: planTurnCarry({ set: v1, entities: inA }).plan,
			entities: inA
		});
		const entities = new Map([[A, inA]]);
		const after = renderChatCarry({
			set: own,
			plan: planChatCarry({ set: own, entities }).plan,
			entities,
			projectId: A,
			projectNames: names
		});
		expect(after.block).toBe(before.block);
		expect(after.notes).toEqual(before.notes);
	});

	it('loads nothing for a project that was not loaded, or an id that sits in another one', () => {
		// B was not loaded (the user can no longer read it): everything of B's is gone.
		const onlyA = new Map([[A, inA]]);
		const lost = planChatCarry({ set, entities: onlyA });
		expect(lost.plan.gone.map((entry) => entry.id)).toEqual([TASK_B]);
		const out = renderChatCarry({
			set,
			plan: lost.plan,
			entities: onlyA,
			projectId: A,
			projectNames: names
		});
		expect(out.block).not.toContain('Lease hunt');
		expect(out.block).not.toContain(TASK_B);
		expect(out.block).not.toContain(SEEN_B);
		expect(out.carryIn.carry.map((entry) => entry.id)).toEqual([DOC_A]);
		expect(out.carryIn.scanned).toEqual([]);

		// A forged pointer: B's task filed under A, and A's task filed under B. Each id is
		// looked up only inside the project it names, so neither loads.
		const forged: TurnWorkingSetV2 = {
			version: 2,
			carry: [task(TASK_B, A), task(TASK_A, B)],
			scanned: [{ id: SEEN_B, kind: 'task', title: 'x', project_id: A }],
			scanned_count: 1
		};
		const plan = planChatCarry({ set: forged, entities: both }).plan;
		expect(plan.load).toEqual([]);
		expect(plan.gone.map((entry) => entry.id)).toEqual([TASK_B, TASK_A]);
		expect(
			renderChatCarry({
				set: forged,
				plan,
				entities: both,
				projectId: A,
				projectNames: names
			}).block
		).toBe('');
	});

	it('shares one text budget across projects', () => {
		const big = (id: string, projectId: string, idle: number) =>
			task(id, projectId, { chars: 6_000, idle });
		const { plan } = planChatCarry({
			set: {
				version: 2,
				carry: [big(TASK_A, A, 1), big(TASK_B, B, 0)],
				scanned: [],
				scanned_count: 0
			},
			entities: both
		});
		// 12,000 chars do not fit in 10,000: the fresher one loads, the other becomes a note.
		expect(plan.load.map(({ item: entry }) => entry.id)).toEqual([TASK_B]);
		expect(plan.over.map(({ item: entry }) => entry.id)).toEqual([TASK_A]);
	});
});
