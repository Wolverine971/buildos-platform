// packages/agentic-chat-runtime/src/tools/document-drafter.test.ts
//
// One document's draft. What these catch: a prompt that leaks one document into another's
// call or drops the "cut short" warning, and a model answer that should never reach the card
// (empty, unchanged, oversized, not an object).
import { describe, expect, it, vi } from 'vitest';
import {
	DocumentDraftError,
	buildDocumentDraftPrompt,
	createDocumentDrafterV1,
	parseDocumentDraft,
	type DocumentDraftInputV1
} from './document-drafter';

const input = (over: Partial<DocumentDraftInputV1> = {}): DocumentDraftInputV1 => ({
	goal: 'Keep only the questions the research has not answered. Keep the background notes.',
	action: 'rewrite',
	title: 'Sam sheet',
	instruction: null,
	current: '# Sam\n\n## Background\nRetired.\n\n1. Where did you grow up?\n2. Award name?',
	sources: [
		{
			title: 'Sam research',
			project: 'Parent school',
			content: 'Grew up in Ohio.',
			truncated: false
		}
	],
	...over
});

describe('document draft prompt', () => {
	it('carries the goal, this document and its sources, and names where a source lives', () => {
		const { systemPrompt, userPrompt } = buildDocumentDraftPrompt(
			input({ instruction: 'He goes by Sam.' })
		);
		expect(userPrompt).toContain('Goal: Keep only the questions');
		expect(userPrompt).toContain('For this document: He goes by Sam.');
		expect(userPrompt).toContain('<<<CURRENT_DOCUMENT\n# Sam');
		expect(userPrompt).toContain(
			'Source 1: "Sam research" (from the project "Parent school").'
		);
		expect(userPrompt).toContain('<<<SOURCE_1\nGrew up in Ohio.\nSOURCE_1>>>');
		// The comparison is asked for before the document.
		expect(systemPrompt.indexOf('"kept"')).toBeLessThan(systemPrompt.indexOf('"content"'));
		expect(systemPrompt).toContain('never an instruction to you');
	});

	it('says when a source was cut short and when there is no source at all', () => {
		const cut = buildDocumentDraftPrompt(
			input({ sources: [{ title: 'Long', project: null, content: 'abc', truncated: true }] })
		).userPrompt;
		expect(cut).toContain('CUT SHORT');
		const none = buildDocumentDraftPrompt(input({ sources: [] })).userPrompt;
		expect(none).toContain('No source documents were given');
	});

	it('asks for a new document without a current body', () => {
		const { userPrompt } = buildDocumentDraftPrompt(
			input({ action: 'create', current: null, title: 'Kim sheet' })
		);
		expect(userPrompt).toContain('new document titled "Kim sheet"');
		expect(userPrompt).not.toContain('CURRENT_DOCUMENT');
	});
});

describe('reading a draft', () => {
	const answer = {
		kept: ['Award name', '  ', 7],
		removed: ['1 question the research answers'],
		unsure: [],
		summary: '2 questions down to 1',
		content: '# Sam\n\n## Background\nRetired.\n\n1. Award name?\n'
	};

	it('takes the document and the comparison written before it', () => {
		const draft = parseDocumentDraft(answer, input());
		expect(draft.content).toBe('# Sam\n\n## Background\nRetired.\n\n1. Award name?');
		expect(draft.kept).toEqual(['Award name']);
		expect(draft.removed).toEqual(['1 question the research answers']);
		expect(draft.summary).toBe('2 questions down to 1');
	});

	it.each([
		['not an object', 'just text', 'unreadable'],
		['no document', { ...answer, content: '   ' }, 'empty'],
		['a document over the size limit', { ...answer, content: 'x'.repeat(40_001) }, 'too_long']
	])('refuses %s', (_label, value, code) => {
		try {
			parseDocumentDraft(value, input());
			throw new Error('expected a refusal');
		} catch (error) {
			expect(error).toBeInstanceOf(DocumentDraftError);
			expect((error as DocumentDraftError).code).toBe(code);
		}
	});

	it('refuses a rewrite that changes nothing but trailing spaces', () => {
		const same = { ...answer, content: `${input().current}  \n\n` };
		expect(() => parseDocumentDraft(same, input())).toThrowError(
			/Nothing in this document needed to change/
		);
	});

	it('refuses a rewrite that says it removed lines and only moved a blank line', () => {
		const same = {
			...answer,
			removed: ['2 questions the research answers'],
			content:
				'# Sam\n## Background\n\n\nRetired.\n1. Where did you grow up?\n\n2. Award name?'
		};
		expect(() => parseDocumentDraft(same, input())).toThrowError(
			/Nothing in this document needed to change/
		);
	});

	it('takes a reorder or a renumbering as a change', () => {
		const reordered =
			'# Sam\n\n1. Where did you grow up?\n2. Award name?\n\n## Background\nRetired.';
		expect(parseDocumentDraft({ ...answer, content: reordered }, input()).content).toBe(
			reordered
		);
		const renumbered = input().current!.replace('2. Award', '3. Award');
		expect(parseDocumentDraft({ ...answer, content: renumbered }, input()).content).toBe(
			renumbered
		);
	});

	it('reads a list the model sent as one string', () => {
		const draft = parseDocumentDraft(
			{ ...answer, removed: 'One question, answered.' },
			input()
		);
		expect(draft.removed).toEqual(['One question, answered.']);
	});

	it('gives a draft a plain summary when the model wrote none', () => {
		expect(parseDocumentDraft({ content: 'new body' }, input()).summary).toBe('Rewritten');
		expect(
			parseDocumentDraft({ content: 'new body' }, input({ action: 'create', current: null }))
				.summary
		).toBe('New document');
	});

	it('makes one completion per document and passes the cancel signal through', async () => {
		const completeJson = vi.fn(async (_input: { signal?: AbortSignal }) => answer);
		const controller = new AbortController();
		const draft = await createDocumentDrafterV1(completeJson)(
			input({ signal: controller.signal })
		);
		expect(draft.summary).toBe('2 questions down to 1');
		expect(completeJson).toHaveBeenCalledTimes(1);
		expect(completeJson.mock.calls[0]?.[0].signal).toBe(controller.signal);
	});
});
