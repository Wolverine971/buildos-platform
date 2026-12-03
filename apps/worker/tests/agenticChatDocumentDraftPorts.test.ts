// apps/worker/tests/agenticChatDocumentDraftPorts.test.ts
//
// The two checkers of a drafted document must be two different model families. SmartLLM
// adds fallback models to every call and the lanes overlap, so a checker only accepts an
// answer from its own family. What this catches: both "independent" checks being answered
// by the same model after a provider fallback, and the row still being called checked.
import { describe, expect, it } from 'vitest';
import {
	AGENTIC_CHAT_DOCUMENT_CHECK_MODELS,
	AGENTIC_CHAT_DOCUMENT_CHECK_TIMEOUT_MS,
	sameModelFamily
} from '../src/workers/agentic-chat/tools/document-drafter-port';

describe('document draft checkers', () => {
	it('are two different model families', () => {
		const families = AGENTIC_CHAT_DOCUMENT_CHECK_MODELS.map(({ model }) => model.split('/')[0]);
		expect(families).toHaveLength(2);
		expect(new Set(families).size).toBe(2);
	});

	it('accept an answer only from their own family', () => {
		const [first, second] = AGENTIC_CHAT_DOCUMENT_CHECK_MODELS;
		expect(sameModelFamily(first.model, first.model)).toBe(true);
		expect(sameModelFamily(`${first.model}-20261101`, first.model)).toBe(true);
		// The other checker's model answering after a fallback is not a second opinion.
		expect(sameModelFamily(first.model, second.model)).toBe(false);
		expect(sameModelFamily(null, first.model)).toBe(false);
	});

	it('give up before the tool cuts a check off', () => {
		expect(AGENTIC_CHAT_DOCUMENT_CHECK_TIMEOUT_MS).toBeLessThan(30_000);
	});
});
