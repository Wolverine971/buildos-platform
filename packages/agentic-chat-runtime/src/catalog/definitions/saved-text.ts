// packages/agentic-chat-runtime/src/catalog/definitions/saved-text.ts
//
// Tasker 178: a long paste stays readable for the whole chat. A long user message (pasted,
// typed, dictated, or attached file text) is kept as a "saved text" of the chat. Later
// messages see a short card ("Saved in this chat", S1, S2) instead of the full text and read
// it back with this tool.
//
// Chat only, and mounted per chat: the web adds it to a turn's tools only when the chat has at
// least one saved text, and the worker then keeps it on every message without asking the tool
// picker. No static surface lists it, and the outside connector never offers it.
//
// The catalog stays import-free, so the name is a literal here; the saved-text test pins it
// to READ_SAVED_TEXT_TOOL_NAME in @buildos/shared-types.
import type { ChatToolDefinition } from '@buildos/shared-types';

export const SAVED_TEXT_TOOL_NAMES = ['read_saved_text'] as const;

export const SAVED_TEXT_TOOL_DEFINITIONS: ChatToolDefinition[] = [
	{
		type: 'function',
		function: {
			name: 'read_saved_text',
			description:
				'Read text the user pasted or attached earlier in this chat. Use the ref from the "Saved in this chat" list. Returns up to 12,000 characters: the whole text when it fits, otherwise the start with next_offset and the list of parts to jump to. find returns up to 5 passages that contain the words (a text match, not a meaning match; 200 characters at most). Read it before you quote it, check a fact in it, or rewrite it.',
			parameters: {
				type: 'object',
				properties: {
					ref: {
						type: 'string',
						description: 'S1, S2 from the "Saved in this chat" list.'
					},
					part: { type: 'integer', minimum: 1, description: 'One numbered part.' },
					find: {
						type: 'string',
						description: 'Plain words to look for in the text.'
					},
					offset: {
						type: 'integer',
						minimum: 0,
						description: 'Continue a cut read from its next_offset.'
					}
				},
				required: ['ref']
			}
		}
	}
];
