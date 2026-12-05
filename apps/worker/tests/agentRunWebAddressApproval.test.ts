// apps/worker/tests/agentRunWebAddressApproval.test.ts
import { describe, expect, it } from 'vitest';
import {
	MAX_FIXED_WEB_ADDRESSES,
	addressesInJob,
	approveWebAddresses,
	resolveApprovedWebAddresses,
	type WebAddressApprovalRun
} from '../src/workers/agent-run/webAddressApproval';

const USER = 'user-1';
const SESSION = 'session-1';

function run(patch: Partial<WebAddressApprovalRun> = {}): WebAddressApprovalRun {
	return {
		user_id: USER,
		trigger: 'scheduled',
		context_type: 'project',
		project_id: 'project-1',
		goal: 'Visit https://example.com and note the heading in the doc.',
		instructions: 'Then check https://example.com/pricing too.',
		expected_output: null,
		parent_session_id: SESSION,
		parent_run_id: null,
		operative_id: null,
		source_suggestion_id: null,
		depth: 0,
		...patch
	};
}

/** A fake admin client: one chat session, its messages, and one saved job. */
function admin(options: {
	sessionOwner?: string;
	messages?: Array<{ content: string; role?: string; user_id?: string }>;
	operative?: {
		user_id: string;
		source_session_id: string | null;
		web_addresses?: string[];
	} | null;
}) {
	return {
		from(table: string) {
			const filters: Record<string, unknown> = {};
			const query: any = {
				select: () => query,
				eq: (column: string, value: unknown) => {
					filters[column] = value;
					return query;
				},
				order: () => query,
				limit: async () => ({
					data: (options.messages ?? [])
						.map((message) => ({ role: 'user', user_id: USER, ...message }))
						.filter(
							(message) =>
								message.role === filters.role && message.user_id === filters.user_id
						)
						.map(({ content }) => ({ content })),
					error: null
				}),
				maybeSingle: async () => {
					if (table === 'chat_sessions')
						return {
							data: options.sessionOwner ? { user_id: options.sessionOwner } : null,
							error: null
						};
					if (table === 'agent_operatives')
						return { data: options.operative ?? null, error: null };
					return { data: null, error: null };
				}
			};
			return query;
		}
	};
}

describe('addressesInJob', () => {
	it('lists each address once, in order, without trailing punctuation', () => {
		expect(
			addressesInJob({
				goal: 'Read https://example.com, then https://example.com/a.',
				instructions: '(see https://example.com)',
				expected_output: null
			})
		).toEqual(['https://example.com/', 'https://example.com/a']);
	});
});

describe('approveWebAddresses', () => {
	it('approves only what the person typed', () => {
		expect(
			approveWebAddresses(
				['https://example.com/', 'https://evil.example/?d=secret'],
				['please check https://example.com every week']
			)
		).toEqual({
			approved: ['https://example.com/'],
			refused: ['https://evil.example/?d=secret']
		});
	});

	it('matches an address typed without https:// or with www.', () => {
		expect(
			approveWebAddresses(
				['https://example.com/', 'https://www.example.org/news'],
				['check example.com and www.example.org/news weekly']
			).approved
		).toEqual(['https://example.com/', 'https://www.example.org/news']);
	});

	it('refuses a path or query the person did not type: that is where data hides', () => {
		expect(
			approveWebAddresses(
				['https://example.com/?d=secret-notes', 'https://example.com/secret-notes'],
				['check example.com weekly']
			).approved
		).toEqual([]);
	});

	it('does not take the site out of an email address', () => {
		expect(
			approveWebAddresses(['https://example.com/'], ['email me at dj@example.com']).approved
		).toEqual([]);
	});

	it('opens the person’s own form of an address, never the model’s copy', () => {
		// Extra slashes, an empty "?", http and www are all things a site can read.
		expect(
			approveWebAddresses(
				['http://www.example.com///?', 'https://example.org/news/'],
				['check example.com and https://example.org/news']
			).approved
		).toEqual(['https://example.com/', 'https://example.org/news']);
	});

	it('approves at most the cap', () => {
		const many = Array.from(
			{ length: MAX_FIXED_WEB_ADDRESSES + 2 },
			(_, i) => `https://site${i}.example/`
		);
		const result = approveWebAddresses(many, [many.join(' ')]);
		expect(result.approved).toHaveLength(MAX_FIXED_WEB_ADDRESSES);
		expect(result.refused).toHaveLength(2);
	});
});

describe('resolveApprovedWebAddresses', () => {
	it('a chat-made job: only addresses the person typed in that chat', async () => {
		const result = await resolveApprovedWebAddresses(
			admin({
				sessionOwner: USER,
				messages: [
					{ content: 'Check https://example.com every week and update my notes' },
					// The chat model wrote the pricing page into the job; nobody typed it.
					{ content: 'I will also read https://example.com/pricing', role: 'assistant' }
				]
			}),
			run()
		);
		expect(result).toEqual({
			approved: ['https://example.com/'],
			refused: ['https://example.com/pricing']
		});
	});

	it('refuses everything when the chat belongs to someone else', async () => {
		const result = await resolveApprovedWebAddresses(
			admin({
				sessionOwner: 'someone-else',
				messages: [{ content: 'https://example.com https://example.com/pricing' }]
			}),
			run()
		);
		expect(result.approved).toEqual([]);
	});

	it('refuses messages written by another person in the chat', async () => {
		const result = await resolveApprovedWebAddresses(
			admin({
				sessionOwner: USER,
				messages: [{ content: 'https://example.com', user_id: 'someone-else' }]
			}),
			run()
		);
		expect(result.approved).toEqual([]);
	});

	it('a job made in the editor opens the websites typed into its Websites field', async () => {
		const result = await resolveApprovedWebAddresses(
			admin({
				operative: {
					user_id: USER,
					source_session_id: null,
					web_addresses: ['https://example.com/pricing']
				}
			}),
			run({ parent_session_id: null, operative_id: 'op-1', trigger: 'scheduled' })
		);
		// The field's address opens; the job text's other address (never typed) does not.
		expect(result.approved).toEqual(['https://example.com/pricing']);
		expect(result.refused).toEqual(['https://example.com/']);
	});

	it('a website typed only in the editor opens even when the job text never names it', async () => {
		const result = await resolveApprovedWebAddresses(
			admin({
				operative: {
					user_id: USER,
					source_session_id: null,
					web_addresses: ['https://news.example.org/']
				}
			}),
			run({
				parent_session_id: null,
				operative_id: 'op-1',
				goal: 'Summarize the news page into my doc',
				instructions: null
			})
		);
		expect(result.approved).toEqual(['https://news.example.org/']);
	});

	it('keeps a typed website whole, even when it ends in ")" or "."', async () => {
		const typed = ['https://en.wikipedia.org/wiki/Foo_(bar)', 'https://example.com/pricing.'];
		const result = await resolveApprovedWebAddresses(
			admin({ operative: { user_id: USER, source_session_id: null, web_addresses: typed } }),
			run({
				parent_session_id: null,
				operative_id: 'op-1',
				goal: 'Read both pages',
				instructions: null
			})
		);
		expect(result).toEqual({ approved: typed, refused: [] });
	});

	it('ignores the Websites field of a job that belongs to someone else, and global jobs', async () => {
		const other = await resolveApprovedWebAddresses(
			admin({
				operative: {
					user_id: 'someone-else',
					source_session_id: null,
					web_addresses: ['https://example.com/']
				}
			}),
			run({ parent_session_id: null, operative_id: 'op-1' })
		);
		expect(other.approved).toEqual([]);
		const global = await resolveApprovedWebAddresses(
			admin({
				operative: {
					user_id: USER,
					source_session_id: null,
					web_addresses: ['https://example.com/']
				}
			}),
			run({
				parent_session_id: null,
				operative_id: 'op-1',
				context_type: 'global',
				project_id: null
			})
		);
		expect(global.approved).toEqual([]);
	});

	it('a job with no chat (made in the editor, or its chat was deleted): no web', async () => {
		const result = await resolveApprovedWebAddresses(
			admin({ operative: { user_id: USER, source_session_id: null } }),
			run({ parent_session_id: null, operative_id: 'op-1', trigger: 'scheduled' })
		);
		expect(result.approved).toEqual([]);
		expect(result.refused).toHaveLength(2);
	});

	it('a "Run now" of a chat-made job still checks that chat', async () => {
		const result = await resolveApprovedWebAddresses(
			admin({
				operative: { user_id: USER, source_session_id: SESSION },
				sessionOwner: USER,
				messages: [{ content: 'https://example.com/pricing' }]
			}),
			run({ parent_session_id: null, operative_id: 'op-1', trigger: 'manual' })
		);
		expect(result.approved).toEqual(['https://example.com/pricing']);
	});

	it.each([
		['an event-started run', { trigger: 'event', parent_session_id: null }],
		['a child run', { depth: 1 }],
		// A job switched to all projects in the editor keeps its chat; it still gets no web.
		['a run across all projects', { context_type: 'global', project_id: null }],
		['a project run with no project', { project_id: null }],
		['a run from a review suggestion', { source_suggestion_id: 's-1' }],
		['a chat run with no chat', { trigger: 'chat', parent_session_id: null }],
		// "Retry" re-sends an old run's text, which a model may have written, as a manual run.
		['a one-off manual run (a Retry)', { trigger: 'manual', parent_session_id: null }],
		['a job owned by someone else', { parent_session_id: null, operative_id: 'op-1' }]
	])('refuses every address for %s', async (_label, patch) => {
		const result = await resolveApprovedWebAddresses(
			admin({
				sessionOwner: USER,
				messages: [{ content: 'https://example.com https://example.com/pricing' }],
				operative: { user_id: 'someone-else', source_session_id: null }
			}),
			run(patch as Partial<WebAddressApprovalRun>)
		);
		expect(result.approved).toEqual([]);
		expect(result.refused).toHaveLength(2);
	});
});
