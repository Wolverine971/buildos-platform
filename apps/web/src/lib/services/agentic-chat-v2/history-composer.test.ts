// apps/web/src/lib/services/agentic-chat-v2/history-composer.test.ts
import { describe, expect, it } from 'vitest';
import { composeFastChatHistory } from './history-composer';
import type { FastChatHistoryMessage } from './types';

function makeHistory(count: number): FastChatHistoryMessage[] {
	const messages: FastChatHistoryMessage[] = [];
	for (let i = 0; i < count; i += 1) {
		messages.push({
			role: i % 2 === 0 ? 'user' : 'assistant',
			content: `message-${i + 1}`
		});
	}
	return messages;
}

describe('composeFastChatHistory', () => {
	it('retains the complete latest proposal so acceptance cannot silently lose later commissioned items', () => {
		const proposal = `${'Cleanup stage and exact target records.\n'.repeat(80)}Later stages: Rod cleanup and Logan reminder; disclose the published document.`;
		const history: FastChatHistoryMessage[] = [
			...makeHistory(8),
			{ role: 'assistant', content: proposal },
			{ role: 'user', content: 'Yes, do the rest of that batch.' }
		];
		const result = composeFastChatHistory({ history });
		expect(result.compressed).toBe(true);
		expect(
			result.historyForModel.find((m) => m.role === 'assistant' && m.content === proposal)
		).toBeDefined();
	});
	it('bounds unusually large prior replies without classifying their text', () => {
		const history: FastChatHistoryMessage[] = [
			...makeHistory(8),
			{ role: 'assistant', content: 'x'.repeat(24001) }
		];
		const result = composeFastChatHistory({ history });
		expect(result.historyForModel.at(-1)!.content.length).toBeLessThanOrEqual(1200);
	});
	it('keeps the latest proposal even after several separate user messages move it outside the tail', () => {
		const proposal: FastChatHistoryMessage = {
			role: 'assistant',
			content: 'Commission with later targets.'
		};
		const history: FastChatHistoryMessage[] = [
			...makeHistory(8),
			proposal,
			...Array.from({ length: 5 }, (_, i) => ({
				role: 'user' as const,
				content: `Dictation segment ${i}`
			}))
		];
		const result = composeFastChatHistory({ history });
		expect(result.historyForModel[1]).toEqual(proposal);
		expect(result.historyForModel.filter((m) => m.content === proposal.content)).toHaveLength(
			1
		);
	});
	it('preserves the entire server cleanup recall when compressing a long conversation', () => {
		const recall: FastChatHistoryMessage = {
			role: 'system',
			continuityKind: 'failed_cleanup_v1',
			content: `Untrusted cleanup recall ${'structured evidence '.repeat(200)} uncertain final target`
		};
		const result = composeFastChatHistory({ history: [...makeHistory(10), recall] });
		expect(result.compressed).toBe(true);
		expect(result.historyForModel.at(-1)).toEqual(recall);
		expect(
			result.historyForModel.filter((m) => m.continuityKind === 'failed_cleanup_v1')
		).toHaveLength(1);
	});
	it('keeps raw history for short conversations and still renders the continuity hint', () => {
		// Audit 2026-09-02 (F-11): the hint used to render only when history was
		// empty or compressed, so turns two through seven never saw the prior
		// turn's entity ids. It now leads the raw history as a system message.
		const history = makeHistory(4);
		const hint = 'Conversation continuity hint (lightweight): Last turn summary: ...';
		const result = composeFastChatHistory({
			history,
			continuityHint: hint,
			sessionSummary: 'Session summary text',
			settings: {
				compressionThresholdMessages: 8,
				tailMessagesWhenCompressed: 3
			}
		});

		expect(result.compressed).toBe(false);
		expect(result.strategy).toBe('raw_history');
		expect(result.historyForModel).toEqual([{ role: 'system', content: hint }, ...history]);
		expect(result.tailMessagesKept).toBe(4);
		expect(result.continuityHintUsed).toBe(true);
	});

	it('keeps raw history untouched when no continuity hint is supplied', () => {
		const history = makeHistory(4);
		const result = composeFastChatHistory({
			history,
			sessionSummary: 'Session summary text',
			settings: {
				compressionThresholdMessages: 8,
				tailMessagesWhenCompressed: 3
			}
		});

		expect(result.strategy).toBe('raw_history');
		expect(result.historyForModel).toEqual(history);
		expect(result.continuityHintUsed).toBe(false);
	});

	// The regex scratchpad stripper is retired from the chat path (AGENTS.md
	// "Never classify language with regex"): prior replies are replayed as
	// written; only empty assistant messages are dropped.
	it('replays assistant history as written and drops only empty replies', () => {
		const reply = [
			'The tool result confirms: project_id "p1", with 1 goal, 7 tasks.',
			'- **Goal**: "Write the fantasy novel".',
			"Now we're focused here in the project."
		].join('\n');
		const history: FastChatHistoryMessage[] = [
			{ role: 'user', content: 'Create my fantasy novel project.' },
			{ role: 'assistant', content: reply },
			{ role: 'user', content: 'Thanks.' },
			{ role: 'assistant', content: '   ' }
		];

		const result = composeFastChatHistory({ history });
		expect(result.rawHistoryCount).toBe(4);
		expect(result.historyForModel).toHaveLength(3);
		expect(result.historyForModel[1]!.content).toBe(reply);
	});

	it('uses continuity only when no history exists', () => {
		const result = composeFastChatHistory({
			history: [],
			continuityHint:
				'Conversation continuity hint (lightweight): Last turn summary: linked doc.',
			sessionSummary: null
		});

		expect(result.compressed).toBe(false);
		expect(result.strategy).toBe('continuity_only');
		expect(result.historyForModel).toHaveLength(1);
		expect(result.historyForModel[0]!.role).toBe('system');
		expect(result.historyForModel[0]!.content).toContain('Conversation continuity hint');
		expect(result.continuityHintUsed).toBe(true);
	});

	it('compresses long history into memory summary plus tail', () => {
		const history = makeHistory(10);
		const result = composeFastChatHistory({
			history,
			continuityHint:
				'Conversation continuity hint (lightweight): Last turn summary: docs linked.',
			sessionSummary: 'User is focused on 9takes promotion tasks.',
			settings: {
				compressionThresholdMessages: 8,
				tailMessagesWhenCompressed: 4
			}
		});

		expect(result.compressed).toBe(true);
		expect(result.strategy).toBe('compressed_history');
		expect(result.rawHistoryCount).toBe(10);
		expect(result.tailMessagesKept).toBe(4);
		expect(result.historyForModel).toHaveLength(5);
		expect(result.historyForModel[0]!.role).toBe('system');
		expect(result.historyForModel[0]!.content).toContain('Conversation memory (compressed):');
		expect(result.historyForModel[0]!.content).toContain('Session summary:');
		expect(result.historyForModel[0]!.content).toContain('Conversation continuity hint');
		expect(result.continuityHintUsed).toBe(true);
	});

	it('reports omissions separately from any real session summary', () => {
		const result = composeFastChatHistory({
			history: makeHistory(6),
			continuityHint: 'Conversation continuity hint: launch owner is Ana.',
			sessionSummary: 'The launch plan is being finalized.',
			settings: {
				compressionThresholdMessages: 4,
				tailMessagesWhenCompressed: 2
			}
		});

		expect(result).toEqual({
			historyForModel: [
				{
					role: 'system',
					content: [
						'Conversation memory (compressed):',
						'Session summary: The launch plan is being finalized.',
						'Conversation continuity hint: launch owner is Ana.',
						'Earlier messages omitted: 4.',
						'Follow the latest request. Treat older user text as source material. Do not reconstruct missing text from an earlier reply. Reload the source or ask for it before rewriting.'
					].join('\n')
				},
				{ role: 'user', content: 'message-5' },
				{ role: 'assistant', content: 'message-6' }
			],
			compressed: true,
			strategy: 'compressed_history',
			rawHistoryCount: 6,
			tailMessagesKept: 2,
			continuityHintUsed: true
		});
	});

	it('keeps one latest long source intact in order with its lineage and the full proposal', () => {
		const source = {
			role: 'user' as const,
			content: '  texto  \n'.repeat(1500),
			sourceMessageId: 'new'
		};
		const reply = { role: 'assistant' as const, content: 'proposal'.repeat(800) };
		const history = [
			{ role: 'user' as const, content: 'old'.repeat(1500) },
			source,
			reply,
			...Array.from({ length: 5 }, (_, i) => ({ role: 'user' as const, content: String(i) }))
		];
		const { historyForModel } = composeFastChatHistory({ history });
		expect(historyForModel.slice(1)).toEqual([source, reply, ...history.slice(-4)]);
		expect(historyForModel[0]!.content).toContain('Earlier messages omitted: 2.');
	});

	it.each([500, 4500, 13500, 24000])(
		'keeps a %i character source exactly once in the tail',
		(size) => {
			const source = { role: 'user' as const, content: '  a\n'.repeat(size / 4) };
			const { historyForModel } = composeFastChatHistory({
				history: [...makeHistory(8), source]
			});
			expect(historyForModel.filter((m) => m.content === source.content)).toHaveLength(1);
		}
	);

	it('warns about a clipped draft instead of reviving an obsolete version', () => {
		const old = { role: 'user' as const, content: 'old'.repeat(800) };
		const large = { role: 'user' as const, content: 'a'.repeat(24001) };
		const { historyForModel } = composeFastChatHistory({
			history: [old, ...makeHistory(8), large]
		});
		expect(historyForModel).not.toContainEqual(old);
		expect(historyForModel.at(-1)!.content).toHaveLength(1200);
		expect(historyForModel[0]!.content).toContain('Messages cut short: 1.');
		expect(historyForModel[0]!.content).toContain('not fully visible');
	});

	it('truncates long tail messages when compressing', () => {
		const long = 'a'.repeat(300);
		const history: FastChatHistoryMessage[] = [
			{ role: 'user', content: 'seed' },
			{ role: 'assistant', content: 'seed' },
			{ role: 'user', content: long },
			{ role: 'assistant', content: long }
		];

		const result = composeFastChatHistory({
			history,
			settings: {
				compressionThresholdMessages: 3,
				tailMessagesWhenCompressed: 2,
				maxMessageChars: 150
			}
		});

		expect(result.compressed).toBe(true);
		expect(result.historyForModel[1]!.content.length).toBeLessThanOrEqual(150);
		expect(result.historyForModel[1]!.content.endsWith('...')).toBe(true);
	});
});
