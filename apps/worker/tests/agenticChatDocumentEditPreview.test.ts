// apps/worker/tests/agenticChatDocumentEditPreview.test.ts
//
// Batch previews (tasker 98 review): calls on the same document execute in
// order, so each is previewed against the body the earlier calls leave behind.
import { describe, expect, it, vi } from 'vitest';
import {
	formatDocumentEditFailures,
	hasDocumentEdits,
	resolveDocumentEdits,
	summarizeDocumentChange,
	type DocumentSectionEditV1,
	type DocumentTextEditV1
} from '@buildos/shared-agent-ops/ontology/document-edits';
import {
	DocumentEditRetryMemory,
	documentEditRetryMemoryFor,
	previewDocumentEditCalls,
	type AgenticChatDocumentEditPreviewPort,
	type DocumentEditPreviewOutcome
} from '../src/workers/agentic-chat/provider/document-edit-preview';
import type { CompletedProviderToolCall } from '../src/workers/agentic-chat/provider/stream-tool-calls';

const PLAN_ID = '11111111-1111-4111-8111-111111111111';
const NOTES_ID = '22222222-2222-4222-8222-222222222222';
const REQUEST = { userId: 'user-1', projectId: 'project-1' };

function updateCall(id: string, args: Record<string, unknown>): CompletedProviderToolCall {
	const json = JSON.stringify(args);
	return {
		id,
		name: 'update_onto_document',
		arguments: args as CompletedProviderToolCall['arguments'],
		canonicalArguments: json,
		canonicalProviderArguments: json
	};
}

/** Resolves like the gateway dry run: against baseContent when given, else the stored body. */
function fakePort(stored: Record<string, string>) {
	const preview = vi.fn(
		async ({
			args,
			baseContent
		}: {
			args: Record<string, unknown>;
			baseContent?: string;
		}): Promise<DocumentEditPreviewOutcome> => {
			const documentId = String(args.document_id);
			const before = baseContent ?? stored[documentId] ?? '';
			let after = typeof args.content === 'string' ? args.content : before;
			if (args.update_strategy === 'append' && before) after = before + '\n\n' + after;
			if (hasDocumentEdits(args)) {
				const resolution = resolveDocumentEdits({
					project_id: 'project-1',
					document_id: documentId,
					content: before,
					edits: (args.edits as DocumentTextEditV1[] | undefined) ?? [],
					section_edits: (args.section_edits as DocumentSectionEditV1[] | undefined) ?? []
				});
				if (resolution.status === 'rejected') {
					return {
						status: 'rejected',
						message: formatDocumentEditFailures(resolution.failures)
					};
				}
				after = resolution.next_content;
			}
			const change = summarizeDocumentChange({
				project_id: 'project-1',
				document_id: documentId,
				before,
				after,
				include_revert_patch: false
			});
			if (!change) return { status: 'previewed', preview: null, next_content: null };
			return {
				status: 'previewed',
				preview: {
					document_id: documentId,
					title: null,
					lines_added: change.lines_added,
					lines_removed: change.lines_removed,
					changed_lines: change.hunks.flatMap((hunk) =>
						hunk.lines
							.filter((line) => line.kind !== 'context')
							.map((line) => `${line.kind === 'add' ? '+' : '-'} ${line.text}`)
					),
					changed_lines_truncated: false
				},
				next_content: after
			};
		}
	);
	return { preview } satisfies AgenticChatDocumentEditPreviewPort;
}

const PLAN = '# Plan\n\n## Scope\n\nShip the beta.\n\n## Notes\n\nNone yet.\n';

describe('previewDocumentEditCalls', () => {
	it('shows a whole-body append as an addition after a previous edit, with zero removals', async () => {
		const port = fakePort({ [PLAN_ID]: PLAN });
		const result = await previewDocumentEditCalls(
			port,
			[
				updateCall('revise', {
					document_id: PLAN_ID,
					edits: [{ old_text: 'Ship the beta.', new_text: 'Launch.' }]
				}),
				updateCall('log', {
					document_id: PLAN_ID,
					update_strategy: 'append',
					content: 'Revision recorded.'
				})
			],
			REQUEST
		);
		expect(result.issues).toEqual([]);
		expect(result.previews.get('log')).toMatchObject({
			lines_removed: 0,
			changed_lines: expect.arrayContaining(['+ Revision recorded.'])
		});
		expect(port.preview.mock.calls[1]![0].baseContent).toContain('Launch.');
	});
	it('previews two replacements and a log append atomically, keeping later sections intact', async () => {
		const brief =
			'# Brief\n\n## Audience\n\nLocal owners.\n\n## Promise\n\nKeep this.\n\n## Action\n\nBook.\n\n## Log\n\nOriginal.\n\n## Guardrails\n\nPRESERVE-EXACTLY';
		const port = fakePort({ [PLAN_ID]: brief });
		const section_edits = [
			{ section: 'Audience', action: 'replace', content: 'New owners.' },
			{ section: 'Action', action: 'replace', content: 'Request a checklist.' },
			{ section: 'Log', action: 'append', content: 'Revised.' }
		];
		const result = await previewDocumentEditCalls(
			port,
			[updateCall('brief', { document_id: PLAN_ID, section_edits })],
			REQUEST
		);
		expect(result.issues).toEqual([]);
		expect(port.preview).toHaveBeenCalledTimes(1);
		const outcome = await port.preview.mock.results[0]!.value;
		expect(outcome.next_content).toBe(
			brief
				.replace('Local owners.', 'New owners.')
				.replace('Book.', 'Request a checklist.')
				.replace('Original.', 'Original.\n\nRevised.')
		);
		const rejected = await previewDocumentEditCalls(
			port,
			[
				updateCall('brief', {
					document_id: PLAN_ID,
					section_edits: [
						...section_edits,
						{ section: 'Missing', action: 'append', content: 'Extra' }
					]
				})
			],
			REQUEST
		);
		expect(rejected.issues).toHaveLength(1);
		expect(rejected.previews.size).toBe(0);
	});

	it('previews a verbatim paste without sending routing metadata or changing the signed call', async () => {
		const port = fakePort({ [PLAN_ID]: PLAN });
		const args = {
			document_id: PLAN_ID,
			content: 'New text.\n\nNext line.',
			content_source: 'user_verbatim',
			props: {}
		};
		const call = updateCall('paste', args);
		const result = await previewDocumentEditCalls(port, [call], REQUEST);
		expect(result.issues).toEqual([]);
		expect(result.previews.has('paste')).toBe(true);
		expect(port.preview.mock.calls[0]![0].args).toEqual({
			document_id: PLAN_ID,
			content: args.content
		});
		expect(call.arguments.content_source).toBe('user_verbatim');
		expect(JSON.parse(call.canonicalArguments)).toEqual(args);
	});

	it('accepts a later edit whose old_text only exists after an earlier call in the batch', async () => {
		const port = fakePort({ [PLAN_ID]: PLAN });
		const calls = [
			updateCall('call-1', {
				document_id: PLAN_ID,
				edits: [
					{ old_text: 'Ship the beta.', new_text: 'Ship the beta.\nInvite ten users.' }
				]
			}),
			updateCall('call-2', {
				document_id: PLAN_ID,
				edits: [{ old_text: 'Invite ten users.', new_text: 'Invite twenty users.' }]
			})
		];

		const result = await previewDocumentEditCalls(port, calls, REQUEST);

		expect(result.issues).toEqual([]);
		expect(port.preview).toHaveBeenCalledTimes(2);
		expect(port.preview.mock.calls[0]![0]).not.toHaveProperty('baseContent');
		expect(port.preview.mock.calls[1]![0].baseContent).toBe(
			PLAN.replace('Ship the beta.', 'Ship the beta.\nInvite ten users.')
		);
		expect(result.previews.get('call-2')?.changed_lines).toEqual([
			'- Invite ten users.',
			'+ Invite twenty users.'
		]);
	});

	it('shows the reviewer that a later whole-body replace overwrites an earlier edit', async () => {
		const port = fakePort({ [PLAN_ID]: PLAN });
		const calls = [
			updateCall('call-1', {
				document_id: PLAN_ID,
				edits: [{ old_text: 'None yet.', new_text: 'Budget is tight.' }]
			}),
			updateCall('call-2', {
				document_id: PLAN_ID,
				content: PLAN.replace('Ship the beta.', 'Ship the beta in May.')
			})
		];

		const result = await previewDocumentEditCalls(port, calls, REQUEST);

		expect(result.issues).toEqual([]);
		// Against the stored body the replace would look like a one-line change;
		// chained, it also reverts call-1's edit.
		expect(result.previews.get('call-2')?.changed_lines).toEqual(
			expect.arrayContaining(['- Budget is tight.', '+ None yet.'])
		);
	});

	it('stops a document chain at a rejected call and keeps other documents independent', async () => {
		const port = fakePort({ [PLAN_ID]: PLAN, [NOTES_ID]: 'Notes body.\n' });
		const calls = [
			updateCall('call-1', {
				document_id: PLAN_ID,
				edits: [{ old_text: 'Ship the alpha.', new_text: 'Ship it.' }]
			}),
			updateCall('call-2', {
				document_id: NOTES_ID,
				edits: [{ old_text: 'Notes body.', new_text: 'Better notes.' }]
			}),
			updateCall('call-3', {
				document_id: PLAN_ID,
				edits: [{ old_text: 'None yet.', new_text: 'Some.' }]
			})
		];

		const result = await previewDocumentEditCalls(port, calls, REQUEST);

		expect(result.issues.map((issue) => issue.toolCall.id)).toEqual(['call-1']);
		expect(result.issues[0]!.errors[0]).toContain(
			'Checked against the stored document before review'
		);
		expect(result.previews.has('call-2')).toBe(true);
		// Never checked against a body it would not see.
		expect(result.previews.has('call-3')).toBe(false);
		expect(port.preview).toHaveBeenCalledTimes(2);
	});

	it('names the chained base when a later call on the same document fails', async () => {
		const port = fakePort({ [PLAN_ID]: PLAN });
		const calls = [
			updateCall('call-1', {
				document_id: PLAN_ID,
				edits: [{ old_text: 'None yet.', new_text: 'Some.' }]
			}),
			updateCall('call-2', {
				document_id: PLAN_ID,
				edits: [{ old_text: 'None yet.', new_text: 'Other.' }]
			})
		];

		const result = await previewDocumentEditCalls(port, calls, REQUEST);

		expect(result.issues.map((issue) => issue.toolCall.id)).toEqual(['call-2']);
		expect(result.issues[0]!.errors[0]).toContain(
			'as the earlier update_onto_document calls in this batch leave it'
		);
	});
});

// A refused "replace this whole block" must not come back as "rename its first line".
// On 2026-12-03 that retry was approved and left one person's 59 lines under another
// person's heading. Synthetic text here; the shape is the same.
describe('a retried block removal cannot turn into a rename', () => {
	const SECTION = [
		'# RIVER GUIDE',
		'## Background',
		'Ran the lower canyon for ten years.',
		'## Questions',
		'1. Which rapids do you scout?',
		'2. What do you carry in the med kit?'
	].join('\n');
	const BODY = `# Intro\n\nNotes.\n\n${SECTION}\n\n# LAST SECTION\n\nKept.`;
	const NEW_HEADING = '# CAMP COOK\n\nNothing open.';
	// One word off ("eleven"), so the block edit does not match.
	const missed = SECTION.replace('ten years', 'eleven years');

	it('refuses the smaller retry before review and says how to remove the section', async () => {
		const port = fakePort({ [PLAN_ID]: BODY });
		const { preview } = port;
		const memory = new DocumentEditRetryMemory();

		const first = await previewDocumentEditCalls(
			port,
			[
				updateCall('c1', {
					document_id: PLAN_ID,
					edits: [{ old_text: missed, new_text: NEW_HEADING }]
				})
			],
			REQUEST,
			memory
		);
		expect(first.issues).toHaveLength(1);

		const retry = await previewDocumentEditCalls(
			port,
			[
				updateCall('c2', {
					document_id: PLAN_ID,
					edits: [{ old_text: '# RIVER GUIDE', new_text: NEW_HEADING }]
				})
			],
			REQUEST,
			memory
		);
		expect(retry.previews.size).toBe(0);
		expect(retry.issues).toHaveLength(1);
		const message = retry.issues[0]!.errors.join(' ');
		expect(message).toContain('quotes only 1 of the 6 lines');
		expect(message).toContain('section_edits');
		// The dry run was never asked: nothing about this call can reach the reviewer.
		expect(preview).toHaveBeenCalledTimes(1);
	});

	it('lets the same removal through when it is done by section', async () => {
		const port = fakePort({ [PLAN_ID]: BODY });
		const memory = new DocumentEditRetryMemory();
		await previewDocumentEditCalls(
			port,
			[
				updateCall('c1', {
					document_id: PLAN_ID,
					edits: [{ old_text: missed, new_text: NEW_HEADING }]
				})
			],
			REQUEST,
			memory
		);
		const fixed = await previewDocumentEditCalls(
			port,
			[
				updateCall('c2', {
					document_id: PLAN_ID,
					edits: [{ old_text: SECTION, new_text: NEW_HEADING }]
				})
			],
			REQUEST,
			memory
		);
		// Quoting the whole block correctly is a real retry of the same edit, not a smaller one.
		expect(fixed.issues).toEqual([]);
		expect(fixed.previews.get('c2')?.lines_removed).toBeGreaterThanOrEqual(6);
	});

	it('leaves ordinary retries alone', () => {
		const memory = new DocumentEditRetryMemory();
		memory.remember({
			document_id: PLAN_ID,
			edits: [{ old_text: missed, new_text: NEW_HEADING }]
		});
		// A different replacement for the heading is a different edit.
		expect(
			memory.shrunkenRetry({
				document_id: PLAN_ID,
				edits: [{ old_text: '# RIVER GUIDE', new_text: '# River guide' }]
			})
		).toBeNull();
		// The same edit on another document.
		expect(
			memory.shrunkenRetry({
				document_id: NOTES_ID,
				edits: [{ old_text: '# RIVER GUIDE', new_text: NEW_HEADING }]
			})
		).toBeNull();
		// Text that was never part of the failed block.
		expect(
			memory.shrunkenRetry({
				document_id: PLAN_ID,
				edits: [{ old_text: '# LAST SECTION', new_text: NEW_HEADING }]
			})
		).toBeNull();
		// A block removal (nothing put in its place) retried in smaller pieces only removes
		// less: there is no heading to end up renamed.
		const removal = new DocumentEditRetryMemory();
		removal.remember({ document_id: PLAN_ID, edits: [{ old_text: missed, new_text: '' }] });
		expect(
			removal.shrunkenRetry({
				document_id: PLAN_ID,
				edits: [{ old_text: '## Questions\n1. Which rapids do you scout?', new_text: '' }]
			})
		).toBeNull();
		// A one-line edit that failed is not remembered at all.
		const small = new DocumentEditRetryMemory();
		small.remember({
			document_id: PLAN_ID,
			edits: [{ old_text: 'Ran the lower canyon', new_text: 'x' }]
		});
		expect(
			small.shrunkenRetry({
				document_id: PLAN_ID,
				edits: [{ old_text: 'Ran', new_text: 'x' }]
			})
		).toBeNull();
	});

	it('keeps one memory per turn', () => {
		const turnA = {};
		const turnB = {};
		expect(documentEditRetryMemoryFor(turnA)).toBe(documentEditRetryMemoryFor(turnA));
		expect(documentEditRetryMemoryFor(turnA)).not.toBe(documentEditRetryMemoryFor(turnB));
	});
});
