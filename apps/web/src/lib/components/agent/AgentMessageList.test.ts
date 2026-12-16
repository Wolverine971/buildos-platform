// apps/web/src/lib/components/agent/AgentMessageList.test.ts
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import AgentMessageList from './AgentMessageList.svelte';
import type { UIMessage } from './agent-chat.types';
import {
	findSavedTextForMessage,
	type ChatSavedTextDestination,
	type ChatSavedTextEntry,
	type ChatSavedTextSaveState,
	type ChatSavedTextsView
} from './chat-saved-texts';

const at = new Date('2026-09-22T12:00:00Z');

// Long enough that the stream reveal paints it at once (resume path), so the
// assertions see the full text without driving animation frames.
const longReply = [
	`**Plan** — ${'steady progress on the launch copy. '.repeat(8)}`,
	'',
	`Second paragraph ${'with more detail about the rollout. '.repeat(8)}`
].join('\n');

function baseProps(messages: UIMessage[], streamingMessageId: string | null = null) {
	return {
		messages,
		streamingMessageId,
		onToggleThinkingBlock: vi.fn(),
		onScroll: vi.fn(),
		displayContextLabel: 'Global'
	};
}

describe('AgentMessageList', () => {
	afterEach(cleanup);

	it('plays the send entrance only for bubbles sent from this client', () => {
		render(
			AgentMessageList,
			baseProps([
				{ id: 'u-old', type: 'user', content: 'Restored question', timestamp: at },
				{
					id: 'u-new',
					renderKey: 'rk-new',
					type: 'user',
					content: 'Fresh question',
					timestamp: at,
					delivery: 'sending'
				}
			])
		);
		const [restored, fresh] = screen.getAllByTestId('agent-chat-user-message');
		expect(restored).not.toHaveClass('bubble-send');
		expect(fresh).toHaveClass('bubble-send');
	});

	it('keeps the same bubble DOM across an optimistic → persisted id swap', async () => {
		const optimistic: UIMessage = {
			id: 'tmp-1',
			renderKey: 'rk-1',
			type: 'user',
			content: 'Ship it?',
			timestamp: at,
			delivery: 'sending'
		};
		const { rerender } = render(AgentMessageList, baseProps([optimistic]));
		const before = screen.getByTestId('agent-chat-user-message');

		await rerender(baseProps([{ ...optimistic, id: 'db-1', delivery: 'sent' }]));

		expect(screen.getByTestId('agent-chat-user-message')).toBe(before);
	});

	it('does not rebuild a finished reply: streaming and final share block DOM', async () => {
		const reply: UIMessage = {
			id: 'a-1',
			type: 'assistant',
			content: longReply,
			timestamp: at
		};
		const { rerender } = render(AgentMessageList, baseProps([reply], 'a-1'));
		const bubble = screen.getByTestId('agent-chat-assistant-message');
		const firstParagraph = bubble.querySelector('.agent-markdown p');
		expect(firstParagraph?.textContent).toContain('Plan');
		expect(bubble.querySelector('.agent-markdown strong')).not.toBeNull();

		await rerender(baseProps([reply], null));

		expect(screen.getByTestId('agent-chat-assistant-message')).toBe(bubble);
		expect(bubble.querySelector('.agent-markdown p')).toBe(firstParagraph);
	});

	it('renders the live preview after durable text on the streaming bubble only', async () => {
		const reply: UIMessage = {
			id: 'a-live',
			type: 'assistant',
			content: longReply,
			timestamp: at,
			metadata: { turn_run_id: 'turn-live' }
		};
		const withPreview = {
			...baseProps([reply], 'a-live'),
			livePreview: { turnRunId: 'turn-live', text: '\n\nStill writing this part' }
		};
		const { rerender } = render(AgentMessageList, withPreview);
		const bubble = () => screen.getByTestId('agent-chat-assistant-message');
		expect(bubble().textContent).toContain('Still writing this part');
		expect(bubble().querySelector('.agent-live-preview')).not.toBeNull();
		// Display-only: the message itself never carries preview text.
		expect(reply.content).toBe(longReply);

		await rerender({ ...withPreview, livePreview: null });
		expect(bubble().textContent).not.toContain('Still writing this part');
		expect(bubble().querySelector('.agent-live-preview')).toBeNull();

		await rerender({ ...withPreview, streamingMessageId: null });
		expect(bubble().textContent).not.toContain('Still writing this part');
	});

	it('marks a reply that Stop froze mid-sentence', () => {
		const reply: UIMessage = {
			id: 'a-stopped',
			type: 'assistant',
			content: longReply,
			timestamp: at,
			metadata: { turn_run_id: 'turn-stopped', stopped: true }
		};
		render(AgentMessageList, baseProps([reply]));
		expect(screen.getByTestId('agent-chat-assistant-message').textContent).toContain('Stopped');
	});

	it('renders a shared-document confirm card under the reply that proposed it', () => {
		const card = {
			status: 'confirmation_required',
			confirmation_kind: 'shared_document_edit_v1',
			card_version: 2,
			client_action: {
				kind: 'confirm_shared_document_edit',
				action_id: '00000000-0000-4000-8000-000000000001',
				card_id: '00000000-0000-4000-8000-000000000001',
				session_id: '00000000-0000-4000-8000-000000000002',
				document_id: '00000000-0000-4000-8000-000000000003',
				document_title: 'Rate card',
				parent_project_id: '00000000-0000-4000-8000-000000000004',
				parent_name: 'Wayne Strategies',
				child_project_id: '00000000-0000-4000-8000-000000000005',
				shared_with_count: 5,
				change: null,
				field_changes: [{ field: 'title', from: 'Rate card', to: 'Rates 2027' }],
				expires_at: '2099-01-01T00:00:00.000Z'
			}
		};
		const { container } = render(
			AgentMessageList,
			baseProps([
				{ id: 'u1', type: 'user', content: 'Raise the strategy rate', timestamp: at },
				{
					id: 'b1',
					type: 'thinking_block',
					content: '',
					timestamp: at,
					status: 'completed',
					activities: [
						{
							id: 'a1',
							content: 'update_onto_document',
							timestamp: at,
							activityType: 'tool_call',
							status: 'completed',
							metadata: { toolName: 'update_onto_document', result: card }
						}
					]
				} as UIMessage,
				{
					id: 'r1',
					type: 'assistant',
					content: 'I’d update "Rate card" in Wayne Strategies.',
					timestamp: at
				}
			])
		);
		const reply = screen.getByTestId('agent-chat-assistant-message');
		const cards = screen.getByTestId('shared-document-edit-cards');
		// Directly after the reply, not above it.
		expect(reply.nextElementSibling).toBe(cards);
		expect(container.textContent).toContain('Title: Rate card → Rates 2027');
		expect(screen.getByRole('button', { name: 'Update shared doc' })).not.toBeDisabled();
	});

	it.each(['global', 'general'] as const)(
		'offers the Workspace chat starters in an empty %s chat',
		(selectedContextType) => {
			render(AgentMessageList, {
				...baseProps([]),
				displayContextLabel: 'Workspace chat',
				selectedContextType,
				onSelectSuggestion: vi.fn()
			});
			expect(
				screen
					.getAllByRole('button')
					.map((button) => button.textContent?.replace('▸', '').trim())
			).toEqual([
				"What's pressing right now?",
				'Where am I at with things?',
				'Pick up where we left off'
			]);
		}
	);

	describe('Saved for this chat (long messages the chat keeps readable)', () => {
		// Fictional notes, long enough to be kept.
		const longNotes = 'Harbor survey notes: tide gauge readings and buoy counts. '.repeat(30);
		const NOTE =
			'BuildOS keeps this text so it can look things up later in this chat. It is not in your project, and it goes away when you delete the chat.';

		function entry(overrides: Partial<ChatSavedTextEntry> = {}): ChatSavedTextEntry {
			return {
				id: 'st-1',
				message_id: 'db-long',
				client_turn_id: null,
				ordinal: 1,
				label: null,
				label_status: 'pending',
				source_kind: 'pasted_text',
				file_names: [],
				saved_document_id: null,
				...overrides
			};
		}

		const HARBOR_PROJECT: ChatSavedTextDestination = {
			kind: 'project',
			project_id: 'p-1',
			name: 'Harbor study',
			shared: false
		};
		const WORKSPACE: ChatSavedTextDestination = {
			kind: 'workspace',
			project_id: null,
			name: 'Workspace',
			shared: false
		};

		function view(
			entries: ChatSavedTextEntry[],
			options: {
				destination?: ChatSavedTextDestination | null;
				state?: ChatSavedTextSaveState;
				save?: (id: string) => Promise<void>;
			} = {}
		): ChatSavedTextsView {
			return {
				forMessage: (message) => findSavedTextForMessage(entries, message),
				destination:
					'destination' in options ? (options.destination ?? null) : HARBOR_PROJECT,
				saveState: () => options.state ?? { status: 'idle' },
				saveToProject: options.save ?? vi.fn(async () => {})
			};
		}

		const restoredLong: UIMessage = {
			id: 'db-long',
			type: 'user',
			content: longNotes,
			timestamp: at
		};
		const shortQuestion: UIMessage = {
			id: 'db-short',
			type: 'user',
			content: 'What was the buoy count?',
			timestamp: at
		};

		function renderWith(
			savedTexts: ChatSavedTextsView,
			messages = [restoredLong, shortQuestion]
		) {
			return render(AgentMessageList, { ...baseProps(messages), savedTexts });
		}

		it('shows the line under a message that has a saved text, and not under one without', () => {
			renderWith(view([entry()]));
			const lines = screen.getAllByTestId('saved-text-line');
			expect(lines).toHaveLength(1);
			const [longRow, shortRow] = screen
				.getAllByTestId('agent-chat-user-message')
				.map((bubble) => bubble.parentElement);
			expect(longRow?.contains(lines[0]!)).toBe(true);
			expect(shortRow?.querySelector('[data-testid="saved-text-line"]')).toBeNull();
			expect(lines[0]!.textContent?.trim()).toBe('Saved for this chat');
		});

		it('shows the label once it lands', () => {
			renderWith(view([entry({ label: 'Harbor survey notes', label_status: 'labelled' })]));
			expect(
				screen.getByRole('button', { name: 'Saved for this chat: Harbor survey notes' })
			).toBeInTheDocument();
		});

		it('shows the file name for an attached file with no label yet', () => {
			renderWith(view([entry({ source_kind: 'attached_file', file_names: ['tides.csv'] })]));
			expect(
				screen.getByRole('button', { name: 'Saved for this chat: tides.csv' })
			).toBeInTheDocument();
		});

		it('finds the live bubble by its turn id, and a restored one by its message id', () => {
			const live: UIMessage = {
				id: 'client-made-id',
				type: 'user',
				content: longNotes,
				timestamp: at,
				delivery: 'sent',
				metadata: { client_turn_id: 'turn-77' }
			};
			renderWith(
				view([
					entry({ id: 'st-1', message_id: 'db-long', label: 'Restored notes' }),
					entry({
						id: 'st-2',
						ordinal: 2,
						message_id: 'stored-id-not-on-screen',
						client_turn_id: 'turn-77',
						label: 'Live notes'
					})
				]),
				[restoredLong, live]
			);
			expect(screen.getByRole('button', { name: /Restored notes/ })).toBeInTheDocument();
			expect(screen.getByRole('button', { name: /Live notes/ })).toBeInTheDocument();
		});

		it('opens the note in place with the two sentences and the Save to project button', async () => {
			renderWith(view([entry({ label: 'Harbor survey notes' })]));
			const line = screen.getByRole('button', { name: /Saved for this chat/ });
			expect(line).toHaveAttribute('aria-expanded', 'false');
			// Points at the note only while the note is there.
			expect(line).not.toHaveAttribute('aria-controls');
			expect(screen.queryByText(NOTE)).toBeNull();
			await fireEvent.click(line);
			expect(line).toHaveAttribute('aria-expanded', 'true');
			const noteId = line.getAttribute('aria-controls');
			expect(noteId && document.getElementById(noteId)?.textContent).toContain(NOTE);
			expect(screen.getByText(NOTE)).toBeInTheDocument();
			expect(screen.getByRole('button', { name: 'Save to project' })).toBeEnabled();
			expect(screen.queryByText('People on this project will be able to see it.')).toBeNull();
		});

		it('says teammates will see it when the chat project is shared', async () => {
			renderWith(
				view([entry()], {
					destination: {
						kind: 'project',
						project_id: 'p-1',
						name: 'Harbor study',
						shared: true
					}
				})
			);
			await fireEvent.click(screen.getByRole('button', { name: /Saved for this chat/ }));
			expect(
				screen.getByText('People on this project will be able to see it.')
			).toBeInTheDocument();
		});

		it('sends the tap to save, and shows saving, saved and failed states', async () => {
			const save = vi.fn(async () => {});
			const { unmount } = renderWith(view([entry()], { save }));
			await fireEvent.click(screen.getByRole('button', { name: /Saved for this chat/ }));
			await fireEvent.click(screen.getByRole('button', { name: 'Save to project' }));
			expect(save).toHaveBeenCalledWith('st-1');
			unmount();

			const saving = renderWith(view([entry()], { state: { status: 'saving' } }));
			await fireEvent.click(screen.getByRole('button', { name: /Saved for this chat/ }));
			expect(screen.getByRole('button', { name: 'Save to project' })).toBeDisabled();
			saving.unmount();

			const saved = renderWith(
				view([entry()], { state: { status: 'saved', documentId: 'doc-9' } })
			);
			await fireEvent.click(screen.getByRole('button', { name: /Saved for this chat/ }));
			expect(screen.getByText('Saved to Harbor study')).toBeInTheDocument();
			expect(screen.queryByRole('button', { name: 'Save to project' })).toBeNull();
			expect(screen.getByRole('link', { name: 'Open' })).toHaveAttribute(
				'href',
				'/?open=document:doc-9'
			);
			saved.unmount();

			renderWith(view([entry()], { state: { status: 'failed' } }));
			await fireEvent.click(screen.getByRole('button', { name: /Saved for this chat/ }));
			expect(screen.getByRole('alert').textContent).toBe(
				'It could not be saved, so please try again.'
			);
			expect(screen.getByRole('button', { name: 'Save to project' })).toBeEnabled();
		});

		it('names the Workspace when the copy goes there, before and after the tap', async () => {
			const before = renderWith(view([entry()], { destination: WORKSPACE }));
			await fireEvent.click(screen.getByRole('button', { name: /Saved for this chat/ }));
			expect(screen.getByRole('button', { name: 'Save to Workspace' })).toBeEnabled();
			expect(screen.queryByRole('button', { name: 'Save to project' })).toBeNull();
			before.unmount();

			renderWith(
				view([entry()], {
					destination: WORKSPACE,
					state: { status: 'saved', documentId: 'doc-5' }
				})
			);
			await fireEvent.click(screen.getByRole('button', { name: /Saved for this chat/ }));
			expect(screen.getByText('Saved to your Workspace')).toBeInTheDocument();
		});

		it('offers no save button until it knows where the copy would go', async () => {
			renderWith(view([entry()], { destination: null }));
			await fireEvent.click(screen.getByRole('button', { name: /Saved for this chat/ }));
			expect(screen.getByText(NOTE)).toBeInTheDocument();
			expect(screen.queryByRole('button', { name: /^Save to/ })).toBeNull();
		});

		it('tells the person when the copy has no first version in history', async () => {
			renderWith(
				view([entry()], {
					state: {
						status: 'saved',
						documentId: 'doc-6',
						warning:
							'The document was created, but its first version could not be recorded in history.'
					}
				})
			);
			await fireEvent.click(screen.getByRole('button', { name: /Saved for this chat/ }));
			expect(screen.getByRole('status').textContent).toBe(
				'The document was created, but its first version could not be recorded in history.'
			);
		});

		it('shows a copy made earlier as saved, from the row itself', async () => {
			renderWith(view([entry({ saved_document_id: 'doc-4' })]));
			await fireEvent.click(screen.getByRole('button', { name: /Saved for this chat/ }));
			expect(screen.getByRole('link', { name: 'Open' })).toHaveAttribute(
				'href',
				'/?open=document:doc-4'
			);
		});

		it('never shows the short name, the tool name, or an id', async () => {
			const { container } = renderWith(
				view([entry({ label: 'Harbor survey notes', saved_document_id: null })])
			);
			await fireEvent.click(screen.getByRole('button', { name: /Saved for this chat/ }));
			const text = container.textContent ?? '';
			expect(text).not.toMatch(/\bS1\b/);
			expect(text).not.toContain('read_saved_text');
			expect(text).not.toContain('st-1');
		});
	});

	it('exposes scrollToLatest for the modal', () => {
		const { component } = render(
			AgentMessageList,
			baseProps([{ id: 'a-2', type: 'assistant', content: 'Hello', timestamp: at }])
		);
		const list = component as unknown as {
			scrollToLatest: (o?: { smooth?: boolean }) => void;
		};
		expect(typeof list.scrollToLatest).toBe('function');
		expect(() => list.scrollToLatest({ smooth: true })).not.toThrow();
	});
});
