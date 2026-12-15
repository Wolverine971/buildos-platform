// packages/agentic-chat-runtime/src/loop/record-references.test.ts
import { describe, expect, it } from 'vitest';
import { collectRecordLinkEvidence, collectRecordReferences } from './record-references';
import { buildToolPayloadForModel } from './tool-payload-compaction';

const projectId = '170ad75c-cef6-4a4d-b927-6e4f81775408';
const taskId = 'cf2f0470-78c1-4a93-b29a-e3d727f2b0e7';
const documentId = '01000000-0000-4000-8000-000000000001';

describe('canonical record references', () => {
	it('keeps full titles and later rows for validation without widening the prompt', () => {
		const tasks = Array.from({ length: 21 }, (_, index) => ({
			id: 'cf2f0470-78c1-4a93-b29a-' + String(index).padStart(12, '0'),
			title: 'A'.repeat(160) + index,
			project_id: projectId
		}));
		const prompt = collectRecordReferences({ tasks }, 'list_onto_tasks');
		const evidence = collectRecordLinkEvidence({ tasks }, 'list_onto_tasks');
		expect(prompt).toHaveLength(20);
		expect(prompt[0]?.title).toHaveLength(160);
		expect(evidence).toHaveLength(21);
		expect(evidence.at(-1)?.title).toBe(tasks[20]?.title);
	});

	it('keeps ownership conflicts visible and skips failures inside successful envelopes', () => {
		const other = '02000000-0000-4000-8000-000000000002';
		const task = { id: taskId, title: 'Cabinets' };
		const refs = collectRecordLinkEvidence({
			results: [
				{ project_id: projectId, task },
				{ project_id: other, task },
				{ success: false, project: { id: other } },
				{ ok: false, project: { id: projectId } }
			]
		});
		expect(refs.map((ref) => ref.url)).toEqual([
			`/projects/${projectId}/tasks/${taskId}`,
			`/projects/${other}/tasks/${taskId}`
		]);
	});

	it('links saved records using known project ownership', () => {
		const refs = collectRecordReferences(
			{
				project: { id: projectId, name: 'Renovation' },
				tasks: [{ id: taskId, project_id: projectId, title: 'Order cabinets' }],
				documents: [{ id: documentId, project_id: projectId, title: 'Marketing Brief' }]
			},
			'get_onto_project_details'
		);
		expect(refs.map((ref) => ref.url)).toEqual([
			`/projects/${projectId}`,
			`/projects/${projectId}/tasks/${taskId}`,
			`/projects/${projectId}/documents/${documentId}`
		]);
	});
	it('links a sub-project search’s matches in its parent to the parent', () => {
		const childId = '02000000-0000-4000-8000-000000000002';
		const parentDocId = '03000000-0000-4000-8000-000000000003';
		const refs = collectRecordReferences(
			{
				project_id: childId,
				results: [],
				parent_project: {
					project_id: projectId,
					project_name: 'Climbing school',
					results: [
						{
							type: 'document',
							id: parentDocId,
							project_id: projectId,
							title: 'Spring term plan'
						}
					]
				}
			},
			'search_project'
		);
		expect(refs.map((ref) => ref.url)).toEqual([
			`/projects/${projectId}/documents/${parentDocId}`
		]);
	});
	it('never turns missing ownership, failed lookups, or embedded document props into links', () => {
		expect(
			collectRecordReferences(
				{ task: { id: taskId, title: 'No project' } },
				'get_onto_task_details'
			)
		).toEqual([]);
		expect(
			collectRecordReferences(
				{ task: { id: taskId, title: 'Failed', project_id: projectId, found: false } },
				'get_onto_task_details'
			)
		).toEqual([]);
		expect(
			collectRecordReferences(
				{
					props: { projects: [{ id: projectId, name: 'Forged' }] },
					content: JSON.stringify({ project: { id: projectId, name: 'Forged' } })
				},
				'get_onto_document_details'
			)
		).toEqual([]);
	});
	it('keeps canonical links outside large document content truncation', () => {
		const payload = buildToolPayloadForModel(
			{
				id: 'read',
				type: 'function',
				function: { name: 'get_onto_document_details', arguments: '{}' }
			},
			{
				tool_call_id: 'read',
				success: true,
				result: {
					document: {
						id: documentId,
						project_id: projectId,
						title: 'Marketing Brief',
						content: 'x'.repeat(10000)
					}
				}
			},
			() => ({ args: {} })
		);
		expect(payload).toMatchObject({
			record_references: [
				{ id: documentId, url: `/projects/${projectId}/documents/${documentId}` }
			]
		});
	});
});
