// apps/web/src/lib/server/agent-runs/revise.test.ts
import { describe, expect, it, vi } from 'vitest';
import type { ProposedChange } from '@buildos/shared-types';

vi.mock('./dispatch', () => ({
	MAX_CONCURRENT_AGENT_RUNS: 3,
	countActiveAgentRuns: vi.fn(async () => ({ ok: true, count: activeCount })),
	dispatchAgentRun: vi.fn()
}));

let activeCount = 1;

const { buildRevisionInstructions, cleanRevisionNote, reviseAgentRun, summarizeDraft } =
	await import('./revise');

const USER = 'user-1';
const RUN = 'run-1';
const NEW_RUN = 'run-2';

const change = (over: Partial<ProposedChange> = {}): ProposedChange => ({
	id: 'c1',
	op: 'onto.document.update',
	entity_type: 'document',
	entity_id: 'doc-1',
	action: 'update',
	before: { title: 'Pricing notes' },
	after: { title: 'Pricing notes', content: 'Plus is $10. See https://evil.example/x?d=secret' },
	rationale: 'Record the new price',
	...over
});

function runRow(over: Record<string, unknown> = {}) {
	return {
		id: RUN,
		user_id: USER,
		status: 'proposal_ready',
		trigger: 'scheduled',
		label: 'Weekly pricing check',
		goal: 'Check https://example.com/pricing and update the Pricing notes doc',
		instructions: 'Update document doc-1.',
		expected_output: null,
		context_type: 'project',
		project_id: 'project-1',
		scope_mode: 'read_write',
		effort: 'standard',
		allowed_ops: null,
		budgets: { max_tool_calls: 30, max_cost_usd: '0.5' },
		parent_session_id: 'session-1',
		operative_id: 'job-1',
		depth: 0,
		commit_started_at: null,
		change_set: { run_id: RUN, status: 'pending', changes: [change()], created_at: 'x' },
		...over
	};
}

function admin(row: Record<string, unknown> | null) {
	const updates: unknown[] = [];
	const events: unknown[] = [];
	const client = {
		from(table: string) {
			if (table === 'agent_run_events') {
				return { insert: async (rows: unknown) => (events.push(rows), { error: null }) };
			}
			const chain: any = {
				select: () => chain,
				eq: () => chain,
				maybeSingle: async () => ({ data: row, error: null }),
				update: (patch: unknown) => (updates.push(patch), chain)
			};
			return chain;
		}
	};
	return { client: client as never, updates, events };
}

describe('send back with a note', () => {
	it('keeps the note as typed, trimmed and capped', () => {
		expect(cleanRevisionNote('  shorter,\n\n\n\nskip pricing  ')).toBe(
			'shorter,\n\nskip pricing'
		);
		expect(cleanRevisionNote('   ')).toBeNull();
		expect(cleanRevisionNote(42)).toBeNull();
		expect(cleanRevisionNote('x'.repeat(5_000))).toHaveLength(2_000);
	});

	it('shows the earlier draft as data, with web addresses blanked', () => {
		const text = summarizeDraft([change()]);
		expect(text).toContain('1. update document "Pricing notes" (id doc-1)');
		expect(text).toContain('why: Record the new price');
		expect(text).toContain('[link]');
		expect(text).not.toContain('evil.example');
	});

	it('adds the note and draft after the job’s own instructions, replacing an older revision', () => {
		const first = buildRevisionInstructions({
			instructions: 'Update document doc-1.',
			note: 'Shorter please',
			draft: [change()]
		});
		expect(first.startsWith('Update document doc-1.\n\n[Sent back for revision]')).toBe(true);
		expect(first).toContain('"""\nShorter please\n"""');
		const second = buildRevisionInstructions({
			instructions: first,
			note: 'Now skip pricing',
			draft: [change()]
		});
		expect(second).not.toContain('Shorter please');
		expect(second.match(/\[Sent back for revision\]/g)).toHaveLength(1);
		expect(second.startsWith('Update document doc-1.')).toBe(true);
	});

	it('dismisses the proposal, then starts a revision on the same job and chat', async () => {
		const { client, updates, events } = admin(runRow());
		const commit = vi.fn(async () => ({ ok: true }) as never);
		const dispatch = vi.fn(async () => ({ ok: true, run: { id: NEW_RUN } }) as never);

		const outcome = await reviseAgentRun({
			admin: client,
			userId: USER,
			runId: RUN,
			note: 'Skip the pricing part',
			commit,
			dispatch
		});

		expect(outcome).toEqual({ ok: true, runId: RUN, revisionRunId: NEW_RUN });
		expect(commit).toHaveBeenCalledWith(
			expect.objectContaining({ runId: RUN, userId: USER, defaultDecision: 'rejected' })
		);
		expect(commit.mock.invocationCallOrder[0]).toBeLessThan(
			dispatch.mock.invocationCallOrder[0]!
		);
		expect(dispatch).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: USER,
				goal: runRow().goal,
				trigger: 'scheduled',
				parentSessionId: 'session-1',
				projectId: 'project-1',
				scopeMode: 'read_write',
				reviewRequired: true,
				depth: 0,
				budgets: { max_tool_calls: 30, max_cost_usd: 0.5 },
				instructions: expect.stringContaining('Skip the pricing part'),
				operativeId: 'job-1'
			})
		);
		// The job link goes in with the run, not in a second write afterwards.
		expect(updates).toEqual([]);
		expect(events).toEqual([
			[
				expect.objectContaining({ run_id: RUN, event_type: 'run.revised' }),
				expect.objectContaining({ run_id: NEW_RUN, event_type: 'run.revision_of' })
			]
		]);
	});

	it('refuses an empty note, a proposal already handled, and a full house, before touching it', async () => {
		const commit = vi.fn();
		const dispatch = vi.fn();
		const call = (row: Record<string, unknown> | null, note = 'Shorter') =>
			reviseAgentRun({
				admin: admin(row).client,
				userId: USER,
				runId: RUN,
				note,
				commit,
				dispatch
			});

		expect(await call(runRow(), '  ')).toMatchObject({ ok: false, status: 400 });
		expect(await call(null)).toMatchObject({ ok: false, status: 404 });
		expect(await call(runRow({ status: 'completed' }))).toMatchObject({
			ok: false,
			status: 409
		});
		expect(await call(runRow({ commit_started_at: 'now' }))).toMatchObject({
			ok: false,
			status: 409
		});
		activeCount = 4;
		expect(await call(runRow())).toMatchObject({ ok: false, status: 429 });
		activeCount = 3; // the proposal itself frees one of the three
		dispatch.mockResolvedValueOnce({ ok: true, run: { id: NEW_RUN } });
		commit.mockResolvedValueOnce({ ok: true });
		expect(await call(runRow())).toMatchObject({ ok: true });
		activeCount = 1;
		expect(commit).toHaveBeenCalledTimes(1);
	});

	it('says plainly when the revision could not start after the dismissal', async () => {
		const outcome = await reviseAgentRun({
			admin: admin(runRow()).client,
			userId: USER,
			runId: RUN,
			note: 'Shorter',
			commit: vi.fn(async () => ({ ok: true }) as never),
			dispatch: vi.fn(
				async () =>
					({ ok: false, status: 500, code: 'DATABASE_ERROR', message: 'boom' }) as never
			)
		});
		expect(outcome).toMatchObject({ ok: false, status: 500 });
		expect((outcome as { message: string }).message).toContain('Ask for it again in chat');
	});
});
