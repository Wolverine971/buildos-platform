// apps/web/src/lib/services/agentic-chat-v2/saved-texts/attached-files.test.ts
import { describe, expect, it } from 'vitest';
import { formatChatDocumentBlock } from '$lib/utils/chat-document-text';
import {
	attachedFilesToMetadata,
	createComposerAttachedFiles,
	readAttachedFilesFromMetadata,
	savedTextSourceFromMessageMetadata,
	toSentAttachedFiles
} from './attached-files';

const PDF_ID = 'b7000000-0000-4000-8000-000000000001';

function documentBlock(fileName: string, text: string): string {
	return formatChatDocumentBlock({
		fileName,
		kind: 'csv',
		text,
		summary: '2 rows',
		truncated: false
	});
}

/** What the composer does: the block goes into the box, then the attach is recorded. */
function attach(
	draft: string,
	files: ReturnType<typeof createComposerAttachedFiles>,
	block: string,
	file: Parameters<ReturnType<typeof createComposerAttachedFiles>['add']>[0]
): string {
	const existing = draft.trimEnd();
	files.add(file, block);
	return existing ? `${existing}\n\n${block}\n\n` : `${block}\n\n`;
}

describe('the attached files the composer keeps beside its draft', () => {
	it('sends only the files whose block is still in the message', () => {
		const files = createComposerAttachedFiles();
		const roster = documentBlock('crew-roster.csv', 'row 1,Ada Fenwick\nrow 2,Tomas Reyes');
		const minutes = documentBlock('council-minutes.csv', 'item 1,repair\nitem 2,budget');
		let draft = 'Compare these two.';
		draft = attach(draft, files, roster, { name: 'crew-roster.csv', kind: 'document' });
		draft = attach(draft, files, minutes, { name: 'council-minutes.csv', kind: 'document' });
		expect(toSentAttachedFiles(files.forMessage(draft.trim()))).toEqual([
			{ name: 'crew-roster.csv', kind: 'document' },
			{ name: 'council-minutes.csv', kind: 'document' }
		]);

		// The person deletes the roster block before sending.
		const edited = draft.replace(roster, '').trim();
		expect(toSentAttachedFiles(files.forMessage(edited))).toEqual([
			{ name: 'council-minutes.csv', kind: 'document' }
		]);
	});

	it('keeps the PDF file id and drops one of two copies when one copy is deleted', () => {
		const files = createComposerAttachedFiles();
		const label = `Attached file: breakwater-survey.pdf (PDF, 3 pages, saved to this project's files, file id ${PDF_ID}).`;
		let draft = '';
		draft = attach(draft, files, label, {
			name: 'breakwater-survey.pdf',
			kind: 'pdf',
			assetId: PDF_ID
		});
		draft = attach(draft, files, label, {
			name: 'breakwater-survey.pdf',
			kind: 'pdf',
			assetId: PDF_ID
		});
		expect(files.forMessage(draft)).toHaveLength(2);
		expect(files.forMessage(label)).toHaveLength(1);
		expect(toSentAttachedFiles(files.forMessage(label))).toEqual([
			{ name: 'breakwater-survey.pdf', kind: 'pdf', assetId: PDF_ID }
		]);
	});

	it('forgets every attach when the draft is cleared', () => {
		const files = createComposerAttachedFiles();
		const roster = documentBlock('crew-roster.csv', 'row 1,Ada Fenwick');
		const draft = attach('', files, roster, { name: 'crew-roster.csv', kind: 'document' });
		files.clear();
		expect(files.forMessage(draft)).toEqual([]);
	});

	it('takes entries back when a send that never landed returns the draft', () => {
		const files = createComposerAttachedFiles();
		const roster = documentBlock('crew-roster.csv', 'row 1,Ada Fenwick');
		const draft = attach('', files, roster, { name: 'crew-roster.csv', kind: 'document' });
		const sent = files.forMessage(draft);
		files.clear();
		files.restore(sent);
		expect(toSentAttachedFiles(files.forMessage(draft))).toEqual([
			{ name: 'crew-roster.csv', kind: 'document' }
		]);
	});

	it('sends at most ten files and never an empty name or a bad file id', () => {
		const files = createComposerAttachedFiles();
		let draft = '';
		for (let i = 0; i < 12; i += 1) {
			const name = `sheet-${i}.csv`;
			draft = attach(draft, files, documentBlock(name, `row ${i}`), {
				name,
				kind: 'document'
			});
		}
		files.add({ name: '   ', kind: 'document' }, 'Attached file: blank');
		files.add({ name: 'odd.pdf', kind: 'pdf', assetId: 'not-an-id' }, 'Attached file: odd.pdf');
		expect(files.forMessage(draft)).toHaveLength(10);
		expect(files.forMessage('Attached file: odd.pdf')).toEqual([
			{ name: 'odd.pdf', kind: 'pdf', insertedFirstLine: 'Attached file: odd.pdf' }
		]);
	});
});

describe('the attached files stored in message metadata', () => {
	it('writes and reads back the same list', () => {
		const metadata = {
			attached_files: attachedFilesToMetadata([
				{ name: 'crew-roster.csv', kind: 'document' },
				{ name: 'breakwater-survey.pdf', kind: 'pdf', assetId: PDF_ID }
			])
		};
		expect(readAttachedFilesFromMetadata(metadata)).toEqual([
			{ name: 'crew-roster.csv', kind: 'document' },
			{ name: 'breakwater-survey.pdf', kind: 'pdf', asset_id: PDF_ID }
		]);
		expect(savedTextSourceFromMessageMetadata(metadata)).toEqual({
			sourceKind: 'attached_file',
			fileNames: ['crew-roster.csv', 'breakwater-survey.pdf'],
			assetId: PDF_ID
		});
	});

	it('treats a malformed list as pasted text', () => {
		const pasted = { sourceKind: 'pasted_text', fileNames: [], assetId: null };
		expect(savedTextSourceFromMessageMetadata(undefined)).toEqual(pasted);
		expect(savedTextSourceFromMessageMetadata([])).toEqual(pasted);
		expect(
			savedTextSourceFromMessageMetadata({
				attached_files: [{ name: 'crew-roster.csv', kind: 'document' }, 'tide-tables.pdf']
			})
		).toEqual(pasted);
	});
});
