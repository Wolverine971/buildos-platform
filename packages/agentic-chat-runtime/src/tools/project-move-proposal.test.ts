// packages/agentic-chat-runtime/src/tools/project-move-proposal.test.ts
//
// propose_move_to_project: the card for moving docs (with the docs nested inside them)
// and tasks into another project. Built from session 73d19f44 (2026-12-03): a project chat
// on one project asked to move a folder and its 7 docs into another project, and the only
// move tool available rearranged docs inside one project. The card must name exactly
// what moves, default the source to the chat's project, and block instead of guessing.
import { describe, expect, it, vi } from 'vitest';
import {
	parseProposalCardEnvelope,
	parseProposalCardNonCardResult,
	proposalCardSpec,
	type ProjectMoveProposalPayloadV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import { AgenticChatToolAccessDeniedError, type AgenticChatToolAccessLevelV1 } from './access-port';
import type { AgenticChatSharedReadContextV1 } from './ontology-reads';
import { executeAgenticChatSharedReadToolV1 } from './shared-read-dispatch';
import { proposeMoveToProject } from './project-move-proposal';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USER = id(1);
const CARD = id(3);
const SESSION = id(4);
const TURN = id(5);
const CADRE = id(10);
const WAYNE = id(11);
const ARCHIVED = id(12);
const READ_ONLY = id(13);
const FOLDER = id(30);
const CHILD_A = id(31);
const CHILD_B = id(32);
const PINNED = id(33);
const TASK = id(34);
const ELSEWHERE = id(35);
const SHARED = id(36);
const LOG = id(37);
const NOTES_FOLDER = id(38);
const NOW = new Date('2026-12-03T22:00:00.000Z');

type Row = Record<string, unknown>;

const project = (projectId: string, name: string, extra: Row = {}): Row => ({
	id: projectId,
	name,
	kind: 'project',
	deleted_at: null,
	archived_at: null,
	merged_into_project_id: null,
	...extra
});

const PROJECTS: Row[] = [
	project(CADRE, 'The Cadre', {
		shared_folder_document_id: SHARED,
		doc_structure: {
			root: [
				{ id: FOLDER, children: [{ id: CHILD_A }, { id: CHILD_B }] },
				{ id: PINNED },
				{ id: SHARED },
				{ id: NOTES_FOLDER, children: [{ id: LOG }] }
			]
		}
	}),
	project(WAYNE, 'Wayne Strategies'),
	project(ARCHIVED, 'Old Thing', { archived_at: '2026-10-01T00:00:00Z' }),
	project(READ_ONLY, 'Shared With Me')
];

const doc = (docId: string, title: string, extra: Row = {}): Row => ({
	id: docId,
	title,
	type_key: 'document.default',
	project_id: CADRE,
	state_key: 'ready',
	deleted_at: null,
	archived_at: null,
	...extra
});

const DOCUMENTS: Row[] = [
	doc(FOLDER, 'DJ Pew Pew content (Instagram)'),
	doc(CHILD_A, 'Billionaires'),
	doc(CHILD_B, 'Sprints'),
	doc(PINNED, 'START HERE', { type_key: 'document.context.start_here' }),
	doc(ELSEWHERE, 'Other project doc', { project_id: WAYNE }),
	doc(SHARED, 'Shared with sub-projects'),
	doc(NOTES_FOLDER, 'Notes'),
	doc(LOG, 'Thinking log', { type_key: 'document.context.thinking_log' })
];

const TASKS: Row[] = [
	{ id: TASK, title: 'Post reel', project_id: CADRE, deleted_at: null, archived_at: null }
];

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
	options: {
		access?: Record<string, AgenticChatToolAccessLevelV1>;
		focusProjectId?: string | null;
		withoutProposal?: boolean;
	} = {}
): AgenticChatSharedReadContextV1 {
	const access = options.access ?? {
		[CADRE]: 'admin',
		[WAYNE]: 'admin',
		[ARCHIVED]: 'admin',
		[READ_ONLY]: 'read'
	};
	const rank = { read: 1, write: 2, admin: 3 } as const;
	return {
		client: fakeClient({
			onto_projects: PROJECTS,
			onto_documents: DOCUMENTS,
			onto_tasks: TASKS
		}) as never,
		userId: USER,
		timezone: null,
		focusProjectId: options.focusProjectId === undefined ? CADRE : options.focusProjectId,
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
		...(options.withoutProposal
			? {}
			: {
					proposal: {
						toolExecutionId: CARD,
						sessionId: SESSION,
						turnRunId: TURN,
						startDuplicateCheck: async () => null,
						now: () => NOW
					}
				})
	};
}

const blockedCode = (result: unknown) => parseProposalCardNonCardResult(result)?.reason_code;

describe('propose_move_to_project', () => {
	it('moves a folder from the chat project into the named project, counting the docs inside it', async () => {
		const args = {
			items: [{ entity: 'document' as const, id: FOLDER }],
			destination_project_id: WAYNE
		};
		const result = await proposeMoveToProject(context(), args);
		const card = parseProposalCardEnvelope(result);
		expect(card?.kind).toBe('project_move');
		const payload = card!.client_action.payload as ProjectMoveProposalPayloadV1;
		expect(payload.source).toEqual({ id: CADRE, name: 'The Cadre' });
		expect(payload.target).toEqual({ id: WAYNE, name: 'Wayne Strategies' });
		expect(payload.items).toEqual([
			{
				entity: 'document',
				id: FOLDER,
				kind: 'doc',
				title: 'DJ Pew Pew content (Instagram)'
			}
		]);
		expect(payload.nested_documents).toBe(2);
		expect(card!.message).toContain(
			'move “DJ Pew Pew content (Instagram)” and the 2 docs inside it from The Cadre to Wayne Strategies'
		);
		// The web resolver re-checks the card against the tool's own arguments.
		expect(proposalCardSpec('project_move').argumentsMatch(args, payload)).toBe(true);
		expect(
			proposalCardSpec('project_move').argumentsMatch(
				{ ...args, destination_project_id: CADRE },
				payload
			)
		).toBe(false);
	});

	it('runs through the shared read dispatch, docs and tasks together', async () => {
		const result = await executeAgenticChatSharedReadToolV1({
			toolName: 'propose_move_to_project',
			context: context(),
			arguments: {
				items: [
					{ entity: 'document', id: CHILD_A },
					{ entity: 'task', id: TASK }
				],
				destination_project_id: WAYNE
			}
		});
		const payload = parseProposalCardEnvelope(result)!.client_action
			.payload as ProjectMoveProposalPayloadV1;
		expect(payload.items.map((item) => item.kind)).toEqual(['doc', 'task']);
		expect(payload.nested_documents).toBe(0);
	});

	it('blocks instead of guessing', async () => {
		const folder = [{ entity: 'document' as const, id: FOLDER }];
		expect(
			blockedCode(
				await proposeMoveToProject(context(), {
					items: folder,
					destination_project_id: CADRE
				})
			)
		).toBe('same_project');
		expect(
			blockedCode(
				await proposeMoveToProject(context(), {
					items: folder,
					destination_project_id: READ_ONLY
				})
			)
		).toBe('target_not_found');
		expect(
			blockedCode(
				await proposeMoveToProject(context(), {
					items: folder,
					destination_project_id: ARCHIVED
				})
			)
		).toBe('target_archived');
		expect(
			blockedCode(
				await proposeMoveToProject(
					context({ access: { [CADRE]: 'read', [WAYNE]: 'admin' } }),
					{
						items: folder,
						destination_project_id: WAYNE
					}
				)
			)
		).toBe('source_not_writable');
		// Pinned docs never leave their project; a doc in another project is not "here".
		expect(
			blockedCode(
				await proposeMoveToProject(context(), {
					items: [
						{ entity: 'document', id: PINNED },
						{ entity: 'document', id: ELSEWHERE }
					],
					destination_project_id: WAYNE
				})
			)
		).toBe('items_not_in_source');
	});

	// The Organize mover refuses these at click time, so no card is offered for them.
	it('blocks a move that would carry the shared folder or a pinned doc inside a folder', async () => {
		const shared = await proposeMoveToProject(context(), {
			items: [{ entity: 'document', id: SHARED }],
			destination_project_id: WAYNE
		});
		expect(blockedCode(shared)).toBe('pinned_document_inside');
		const nested = await proposeMoveToProject(context(), {
			items: [{ entity: 'document', id: NOTES_FOLDER }],
			destination_project_id: WAYNE
		});
		expect(blockedCode(nested)).toBe('pinned_document_inside');
		expect(parseProposalCardNonCardResult(nested)?.message).toContain('“Thinking log”');
	});

	it('needs a source outside a project chat, and a card host', async () => {
		await expect(
			proposeMoveToProject(context({ focusProjectId: null }), {
				items: [{ entity: 'document', id: FOLDER }],
				destination_project_id: WAYNE
			})
		).rejects.toThrow('source_project_id is required');
		const fromGlobal = await proposeMoveToProject(context({ focusProjectId: null }), {
			items: [{ entity: 'document', id: FOLDER }],
			destination_project_id: WAYNE,
			source_project_id: CADRE
		});
		expect(parseProposalCardEnvelope(fromGlobal)?.kind).toBe('project_move');
		await expect(
			proposeMoveToProject(context({ withoutProposal: true }), {
				items: [{ entity: 'document', id: FOLDER }],
				destination_project_id: WAYNE
			})
		).rejects.toThrow('only available where chat can show its card');
	});
});
