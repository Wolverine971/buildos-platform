// packages/agentic-chat-runtime/src/tools/artifact-draft.test.ts
//
// draft_artifact: chat asks for a page, a separate writer writes it, and the draft goes on a
// card. These tests use a made-up project and a fake writer (no model, no network). They
// check what a person would notice: a bad page never reaches a card, the page text never
// rides in what the chat model sees, totals are worked out in code, a change builds on the
// right page, and one chat cannot reach another chat's draft or another project's artifact.
import { describe, expect, it, vi } from 'vitest';
import {
	artifactTextHash,
	buildProposalCardEnvelopeV1,
	parseArtifactCardDetails,
	parseProposalCardEnvelope,
	parseProposalCardNonCardResult,
	proposalCardSpec,
	type ArtifactProposalPayloadV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import { ARTIFACT_END_MARKER } from '@buildos/shared-agent-ops/artifacts';
import { AgenticChatToolAccessDeniedError, type AgenticChatToolAccessLevelV1 } from './access-port';
import { draftArtifact, type ArtifactWriterPortV1 } from './artifact-draft';
import { buildArtifactProjectData } from './artifact-data';
import type { AgenticChatSharedReadContextV1 } from './ontology-reads';
import { executeAgenticChatSharedReadToolV1 } from './shared-read-dispatch';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USER = id(1);
const CARD = id(3);
const SESSION = id(4);
const OTHER_SESSION = id(6);
const TURN = id(5);
const CAFE = id(10);
const READ_ONLY = id(11);
const ARCHIVED = id(12);
const OTHER = id(13);
const EARLIER_CARD = id(20);
const SAVED_CARD = id(21);
const FOREIGN_CARD = id(22);
const ARTIFACT = id(30);
const OTHER_ARTIFACT = id(31);
const ACTOR = id(40);
const NOW = new Date('2026-12-16T15:00:00.000Z');

type Row = Record<string, unknown>;

const BODY = `<section id="top" data-kind="header">
	<h1 id="name"></h1>
	<p class="lead">Where the relaunch stands.</p>
</section>

<section id="numbers" data-kind="stats">
	<h2>Open work</h2>
	<div class="stat-value" data-stat="overdue"></div>
</section>

<script>
(function () {
	document.getElementById('name').textContent = Page.data.project.name;
	Page.ready();
})();
</script>`;
const page = (body: string, title = 'Relaunch status') =>
	`<page title="${title}">\n${body}\n</page>\n${ARTIFACT_END_MARKER}\n`;
const edit = (search: string, replace: string) =>
	`<<<<<<< SEARCH\n${search}\n=======\n${replace}\n>>>>>>> REPLACE\n${ARTIFACT_END_MARKER}\n`;

const PROJECTS: Row[] = [
	{
		id: CAFE,
		name: 'Cafe relaunch',
		description: 'New site',
		state_key: 'active',
		deleted_at: null,
		archived_at: null,
		merged_into_project_id: null
	},
	{
		id: READ_ONLY,
		name: 'Shared with me',
		deleted_at: null,
		archived_at: null,
		merged_into_project_id: null
	},
	{
		id: ARCHIVED,
		name: 'Old thing',
		deleted_at: null,
		archived_at: '2026-10-01T00:00:00Z',
		merged_into_project_id: null
	},
	{
		id: OTHER,
		name: 'Other project',
		deleted_at: null,
		archived_at: null,
		merged_into_project_id: null
	}
];

const task = (n: number, extra: Row): Row => ({
	id: id(100 + n),
	project_id: CAFE,
	title: `Task ${n}`,
	state_key: 'todo',
	priority: null,
	due_at: null,
	due_date: null,
	start_at: null,
	start_date: null,
	completed_at: null,
	deleted_at: null,
	archived_at: null,
	...extra
});
const TASKS: Row[] = [
	task(1, { state_key: 'done', completed_at: '2026-12-14T18:00:00Z' }),
	task(2, { state_key: 'done', completed_at: '2026-11-01T18:00:00Z' }),
	task(3, { state_key: 'in_progress', due_date: '2026-12-10' }),
	task(4, { state_key: 'blocked', due_date: '2026-12-20' }),
	task(5, { state_key: 'todo', due_date: '2026-12-16' }),
	task(6, { state_key: 'todo' }),
	task(7, { state_key: 'todo', deleted_at: '2026-12-01T00:00:00Z' }),
	task(8, { project_id: OTHER, title: 'Secret task of another project' })
];

const DATA_JSON = JSON.stringify({ project: { name: 'Cafe relaunch' }, summary: { overdue: 1 } });
const storedCard = (
	cardId: string,
	sessionId: string,
	extra: Partial<ArtifactProposalPayloadV1> = {},
	resolution: Row | null = null
) => {
	const payload: ArtifactProposalPayloadV1 = {
		version: 1,
		project: { id: CAFE, name: 'Cafe relaunch' },
		title: 'Relaunch status',
		mode: 'new',
		draft_id: cardId,
		artifact_id: null,
		base_version: null,
		base_card_id: null,
		request: 'A status page.',
		data_source: 'project',
		body_hash: artifactTextHash(BODY),
		data_hash: artifactTextHash(DATA_JSON),
		body_chars: BODY.length,
		sections: [],
		notes: [],
		written_at: '2026-12-16T14:00:00.000Z',
		...extra
	};
	// Built by the same function the tool uses, then stored the way the worker stores it.
	const envelope = buildProposalCardEnvelopeV1({
		kind: 'artifact',
		cardId,
		sessionId,
		proposedAt: '2026-12-16T14:00:00.000Z',
		payload,
		message: ''
	});
	return {
		id: cardId,
		session_id: sessionId,
		tool_name: 'draft_artifact',
		result: {
			...envelope,
			...(resolution ? { card_resolution: resolution } : {}),
			card_details: { version: 1, title: 'Relaunch status', body: BODY, data_json: DATA_JSON }
		} as Row
	};
};

function fakeClient(tables: Record<string, Row[]>) {
	const from = vi.fn((table: string) => {
		const filters: Array<(row: Row) => boolean> = [];
		let limit: number | null = null;
		const query: any = {
			select: () => query,
			eq: (key: string, value: unknown) => (filters.push((row) => row[key] === value), query),
			in: (key: string, values: unknown[]) => (
				filters.push((row) => values.includes(row[key])),
				query
			),
			is: (key: string, value: unknown) => (
				filters.push((row) => (row[key] ?? null) === value),
				query
			),
			order: () => query,
			limit: (value: number) => ((limit = value), query),
			abortSignal: () => query,
			then: (resolve: (value: unknown) => void, reject: (error: unknown) => void) => {
				const rows = (tables[table] ?? []).filter((row) => filters.every((f) => f(row)));
				return Promise.resolve({
					data: limit === null ? rows : rows.slice(0, limit),
					error: null
				}).then(resolve, reject);
			}
		};
		return query;
	});
	return { from };
}

function context(
	writer: ArtifactWriterPortV1 | undefined,
	options: {
		tables?: Record<string, Row[]>;
		focusProjectId?: string | null;
		sessionId?: string;
	} = {}
): AgenticChatSharedReadContextV1 {
	const access: Record<string, AgenticChatToolAccessLevelV1> = {
		[CAFE]: 'write',
		[READ_ONLY]: 'read',
		[ARCHIVED]: 'admin',
		[OTHER]: 'write'
	};
	const rank = { read: 1, write: 2, admin: 3 } as const;
	return {
		client: fakeClient({
			onto_projects: PROJECTS,
			onto_tasks: TASKS,
			onto_milestones: [],
			onto_goals: [],
			onto_plans: [],
			onto_task_assignees: [
				{
					task_id: id(103),
					assignee_actor_id: ACTOR,
					project_id: CAFE,
					created_at: '2026-12-01T00:00:00Z'
				}
			],
			onto_actors: [{ id: ACTOR, name: 'Maya' }],
			...options.tables
		}) as never,
		userId: USER,
		timezone: 'UTC',
		focusProjectId: options.focusProjectId === undefined ? CAFE : options.focusProjectId,
		chatSessionId: options.sessionId ?? SESSION,
		access: {
			getActorId: async () => USER,
			resolveProjectSummaries: async () => [],
			assertProjectAccess: async (projectId: string, level: AgenticChatToolAccessLevelV1) => {
				const granted = access[projectId];
				if (!granted || rank[granted] < rank[level])
					throw new AgenticChatToolAccessDeniedError();
			},
			assertEntityAccess: async () => undefined
		},
		proposal: {
			toolExecutionId: CARD,
			sessionId: options.sessionId ?? SESSION,
			turnRunId: TURN,
			startDuplicateCheck: async () => null,
			now: () => NOW
		},
		...(writer ? { artifactWriter: writer } : {})
	};
}

const writerOf = (...replies: string[]) => {
	const calls: Array<{ systemPrompt: string; userPrompt: string }> = [];
	const writer: ArtifactWriterPortV1 = async ({ systemPrompt, userPrompt }) => {
		calls.push({ systemPrompt, userPrompt });
		const text = replies[Math.min(calls.length - 1, replies.length - 1)]!;
		return { text, model: 'fake' };
	};
	return { writer, calls };
};
const blockedCode = (result: unknown) => parseProposalCardNonCardResult(result)?.reason_code;
const cardOf = (result: unknown) => {
	const card = parseProposalCardEnvelope(result);
	if (!card) throw new Error(`not a card: ${JSON.stringify(result).slice(0, 200)}`);
	return { card, payload: card.client_action.payload as ArtifactProposalPayloadV1 };
};
const NEW = { title: 'Relaunch status', brief: 'A status page the owner can scan in ten seconds.' };

describe('draft_artifact: a new page', () => {
	it('puts a good page on a card, with the page text beside it and not in what the model sees', async () => {
		const { writer, calls } = writerOf(page(BODY));
		const result = await draftArtifact(context(writer), NEW);
		const { card, payload } = cardOf(result);
		expect(payload).toMatchObject({
			mode: 'new',
			draft_id: CARD,
			artifact_id: null,
			base_card_id: null,
			project: { id: CAFE, name: 'Cafe relaunch' },
			title: 'Relaunch status',
			data_source: 'project'
		});
		expect(payload.sections.map((section) => section.id)).toEqual(['top', 'numbers']);
		const details = parseArtifactCardDetails((result as Row).card_details, payload);
		expect(details?.body).toBe(BODY);
		// What the chat model is handed back: no page text, and the id to build on.
		expect(JSON.stringify(card.model_view)).not.toContain('Page.ready');
		expect(card.message).not.toContain('Page.ready');
		expect(card.message).toContain(CARD);
		// The tool's own arguments match the card, or the web would refuse the click.
		expect(proposalCardSpec('artifact').argumentsMatch(NEW, payload)).toBe(true);
		expect(calls).toHaveLength(1);
	});

	it('works out the totals in code and shows the writer the shape, not the rows', async () => {
		const { writer, calls } = writerOf(page(BODY));
		const result = await draftArtifact(context(writer), NEW);
		const { payload } = cardOf(result);
		const data = JSON.parse(
			parseArtifactCardDetails((result as Row).card_details, payload)!.data_json
		);
		// 6 live tasks in this project; the deleted one and the other project's are not counted.
		expect(data.summary).toMatchObject({
			total_tasks: 6,
			done: 2,
			in_progress: 1,
			blocked: 1,
			not_started: 2,
			overdue: 1,
			due_next_7_days: 2,
			done_last_7_days: 1,
			percent_done: 33
		});
		expect(data.project.today).toBe('2026-12-16');
		expect(data.tasks.find((row: Row) => row.title === 'Task 3')?.owner).toBe('Maya');
		expect(JSON.stringify(data)).not.toContain('Secret task');
		const prompt = calls[0]!.userPrompt;
		expect(prompt).toContain(
			'status is always one of: "blocked", "done", "in_progress", "todo"'
		);
		expect(prompt).toContain('array of 6 objects');
		// Only a few sample rows are shown: the last task in the list is not among them.
		expect(prompt).not.toContain('"Task 2"');
	});

	it('asks once more with the problems spelled out, then uses the fixed page', async () => {
		const bad = BODY.replace('Page.ready();', "fetch('https://example.com/x'); Page.ready();");
		const { writer, calls } = writerOf(page(bad), page(BODY));
		const { payload } = cardOf(await draftArtifact(context(writer), NEW));
		expect(calls).toHaveLength(2);
		expect(calls[1]!.userPrompt).toContain('could not be used');
		expect(calls[1]!.userPrompt).toContain('fetch');
		expect(payload.body_hash).toBe(artifactTextHash(BODY));
	});

	it('never puts a page that reaches outside, or a cut-off page, on a card', async () => {
		const bad = BODY.replace(
			'Page.ready();',
			"new Image().src = 'https://example.com/?d=' + 1; Page.ready();"
		);
		expect(blockedCode(await draftArtifact(context(writerOf(page(bad)).writer), NEW))).toBe(
			'page_not_usable'
		);
		const cutOff = `<page title="x">\n${BODY}`;
		expect(blockedCode(await draftArtifact(context(writerOf(cutOff).writer), NEW))).toBe(
			'page_not_usable'
		);
	});

	it('builds a page with no project data when asked', async () => {
		const { writer, calls } = writerOf(page(BODY));
		const result = await draftArtifact(context(writer), { ...NEW, data: 'none' });
		const { payload } = cardOf(result);
		expect(payload.data_source).toBe('none');
		expect(parseArtifactCardDetails((result as Row).card_details, payload)?.data_json).toBe(
			'{}'
		);
		expect(calls[0]!.userPrompt).toContain('Page.data is empty');
	});

	it('refuses without a card when the project cannot take a page', async () => {
		const { writer, calls } = writerOf(page(BODY));
		expect(
			blockedCode(await draftArtifact(context(writer), { ...NEW, project_id: READ_ONLY }))
		).toBe('project_not_writable');
		expect(
			blockedCode(await draftArtifact(context(writer), { ...NEW, project_id: ARCHIVED }))
		).toBe('project_unavailable');
		expect(blockedCode(await draftArtifact(context(undefined), NEW))).toBe(
			'writer_unavailable'
		);
		// No model call was paid for on any of those.
		expect(calls).toHaveLength(0);
	});

	it('needs a title and a brief, and a project', async () => {
		const { writer } = writerOf(page(BODY));
		await expect(draftArtifact(context(writer), { title: 'x' })).rejects.toThrow(/brief/);
		await expect(draftArtifact(context(writer, { focusProjectId: null }), NEW)).rejects.toThrow(
			/project_id/
		);
		await expect(draftArtifact(context(writer), { based_on: EARLIER_CARD })).rejects.toThrow(
			/change/
		);
	});

	it('is reachable through the shared tool dispatcher', async () => {
		const { writer } = writerOf(page(BODY));
		const result = await executeAgenticChatSharedReadToolV1({
			toolName: 'draft_artifact',
			context: context(writer),
			arguments: NEW
		});
		const { payload } = cardOf(result);
		// The dispatcher's own post-processing must leave the page text exactly as written.
		expect(parseArtifactCardDetails((result as Row).card_details, payload)?.body).toBe(BODY);
	});
});

describe('draft_artifact: a change', () => {
	const tables = (extra: Record<string, Row[]> = {}) => ({
		chat_tool_executions: [
			storedCard(EARLIER_CARD, SESSION),
			storedCard(
				SAVED_CARD,
				SESSION,
				{},
				{
					version: 1,
					card_id: SAVED_CARD,
					kind: 'artifact',
					choice: 'apply',
					outcome: 'applied',
					resolved_at: '2026-12-16T14:05:00.000Z',
					reason_code: null,
					receipt: { project_id: CAFE, artifact_id: ARTIFACT, version: 1 }
				}
			),
			storedCard(FOREIGN_CARD, OTHER_SESSION)
		],
		onto_artifacts: [
			{
				id: ARTIFACT,
				project_id: CAFE,
				title: 'Relaunch status',
				head_version: 2,
				deleted_at: null
			},
			{
				id: OTHER_ARTIFACT,
				project_id: OTHER,
				title: 'Elsewhere',
				head_version: 1,
				deleted_at: null
			}
		],
		onto_artifact_versions: [
			{
				artifact_id: ARTIFACT,
				number: 2,
				title: 'Relaunch status v2',
				body: BODY.replace('Open work', 'Still open'),
				data: { summary: { overdue: 2 } },
				data_source: 'project'
			},
			{
				artifact_id: OTHER_ARTIFACT,
				number: 1,
				title: 'Elsewhere',
				body: BODY,
				data: {},
				data_source: 'none'
			}
		],
		...extra
	});
	const CHANGE = { based_on: EARLIER_CARD, change: 'Call the second heading "Late work".' };
	const goodEdit = edit('	<h2>Open work</h2>', '	<h2>Late work</h2>');

	it('edits an unsaved draft in place: still a new page, built on that draft', async () => {
		const { writer, calls } = writerOf(goodEdit);
		const result = await draftArtifact(context(writer, { tables: tables() }), CHANGE);
		const { payload } = cardOf(result);
		expect(payload).toMatchObject({
			mode: 'new',
			artifact_id: null,
			base_card_id: EARLIER_CARD,
			title: 'Relaunch status'
		});
		const details = parseArtifactCardDetails((result as Row).card_details, payload)!;
		expect(details.body).toContain('Late work');
		expect(details.body).not.toContain('Open work');
		// The data is the frozen copy the first draft was built on, not a fresh read.
		expect(details.data_json).toBe(DATA_JSON);
		expect(calls[0]!.userPrompt).toContain('# Current body');
		expect(proposalCardSpec('artifact').argumentsMatch(CHANGE, payload)).toBe(true);
	});

	it('makes the next version when the draft it builds on was saved', async () => {
		const { writer } = writerOf(goodEdit);
		const { payload } = cardOf(
			await draftArtifact(context(writer, { tables: tables() }), {
				...CHANGE,
				based_on: SAVED_CARD
			})
		);
		expect(payload).toMatchObject({
			mode: 'revision',
			artifact_id: ARTIFACT,
			base_version: 1,
			base_card_id: SAVED_CARD
		});
	});

	it('changes a saved artifact from its current version', async () => {
		const { writer, calls } = writerOf(edit('	<h2>Still open</h2>', '	<h2>Late work</h2>'));
		const args = { based_on: ARTIFACT, change: 'Rename the heading.' };
		const { payload } = cardOf(
			await draftArtifact(context(writer, { tables: tables() }), args)
		);
		expect(payload).toMatchObject({
			mode: 'revision',
			artifact_id: ARTIFACT,
			base_version: 2,
			base_card_id: null
		});
		expect(calls[0]!.userPrompt).toContain('Still open');
		expect(proposalCardSpec('artifact').argumentsMatch(args, payload)).toBe(true);
	});

	it('asks again when an edit does not fit, then rewrites the page as the net', async () => {
		const miss = edit('	<h2>Not in the page</h2>', '	<h2>Late work</h2>');
		const { writer, calls } = writerOf(
			miss,
			miss,
			page(BODY.replace('Open work', 'Late work'))
		);
		const { payload } = cardOf(
			await draftArtifact(context(writer, { tables: tables() }), CHANGE)
		);
		expect(calls).toHaveLength(3);
		expect(calls[1]!.userPrompt).toContain('could not be applied');
		expect(calls[2]!.userPrompt).toContain('The page as it is now');
		expect(payload.body_hash).toBe(artifactTextHash(BODY.replace('Open work', 'Late work')));
	});

	it('says so when the change left the page as it was', async () => {
		const { writer } = writerOf(edit('	<h2>Open work</h2>', '	<h2>Open work</h2>'));
		const result = await draftArtifact(context(writer, { tables: tables() }), CHANGE);
		expect(parseProposalCardNonCardResult(result)).toMatchObject({
			status: 'no_change',
			reason_code: 'page_unchanged'
		});
	});

	it('cannot reach another chat’s draft or another project’s artifact', async () => {
		const { writer, calls } = writerOf(goodEdit);
		const ctx = context(writer, { tables: tables() });
		expect(blockedCode(await draftArtifact(ctx, { ...CHANGE, based_on: FOREIGN_CARD }))).toBe(
			'base_not_found'
		);
		expect(blockedCode(await draftArtifact(ctx, { ...CHANGE, based_on: OTHER_ARTIFACT }))).toBe(
			'base_not_found'
		);
		expect(blockedCode(await draftArtifact(ctx, { ...CHANGE, based_on: id(999) }))).toBe(
			'base_not_found'
		);
		expect(calls).toHaveLength(0);
	});

	it('refuses a stored draft whose text was changed after the card was made', async () => {
		const tampered = storedCard(EARLIER_CARD, SESSION);
		(tampered.result.card_details as Row).body = BODY.replace(
			'Page.ready();',
			"fetch('x'); Page.ready();"
		);
		const { writer } = writerOf(goodEdit);
		const result = await draftArtifact(
			context(writer, { tables: tables({ chat_tool_executions: [tampered] }) }),
			CHANGE
		);
		expect(blockedCode(result)).toBe('base_not_found');
	});
});

describe('buildArtifactProjectData', () => {
	it('refuses a project the person cannot read', async () => {
		await expect(
			buildArtifactProjectData(context(undefined), id(555), NOW)
		).rejects.toBeInstanceOf(AgenticChatToolAccessDeniedError);
	});
});
