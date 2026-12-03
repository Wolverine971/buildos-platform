// apps/worker/tests/agenticChatDelegateTaskMutationAdapter.test.ts
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
	AgenticChatDelegateTaskMutationAdapter,
	classifyDispatchError
} from '../src/workers/agentic-chat/mutations/delegate-task-adapter';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';
const JOB_ID = '33333333-3333-4333-8333-333333333333';
const EFFECT_ID = '44444444-4444-4444-8444-444444444444';
const USER_ID = '55555555-5555-4555-8555-555555555555';
const SESSION_ID = '66666666-6666-4666-8666-666666666666';

function mutationInput(overrides: Record<string, unknown> = {}) {
	return {
		effectId: EFFECT_ID,
		downstreamIdempotencyKey: `chat-effect:${EFFECT_ID}`,
		toolName: 'delegate_task',
		operationName: 'util.agent.delegate',
		downstreamIdempotencySupported: false,
		arguments: {
			goal: 'Prepare the marketing reorientation proposal',
			label: 'Reorient marketing',
			project_id: PROJECT_ID,
			instructions: `Update the exact discovered working set in project ${PROJECT_ID}; stage every change for review.`,
			expected_output: 'One coherent staged change set.',
			max_tool_calls: 32,
			max_cost_usd: 0.75
		},
		providerToolCallId: 'provider-delegate-task',
		executionInput: {
			claim: { userId: USER_ID, sessionId: SESSION_ID },
			requestPayload: {
				message: 'Reorient this project toward weekend hikers',
				context: { type: 'project', entityId: PROJECT_ID, projectId: PROJECT_ID }
			},
			artifact: {
				prepared: {
					toolSurface: {
						surfaceProfile: 'project_write_document',
						toolNames: ['delegate_task'],
						definitions: [
							{
								type: 'function',
								function: {
									name: 'delegate_task',
									description: 'Prepare a reviewable project proposal',
									parameters: { type: 'object', properties: {} }
								}
							}
						]
					}
				}
			}
		},
		signal: new AbortController().signal,
		...overrides
	} as never;
}

function dispatchReceipt() {
	return {
		data: {
			run: {
				id: RUN_ID,
				user_id: USER_ID,
				project_id: PROJECT_ID,
				context_type: 'project',
				scope_mode: 'read_write',
				review_required: true,
				status: 'queued'
			},
			job_id: JOB_ID
		},
		error: null
	};
}

describe('AgenticChatDelegateTaskMutationAdapter', () => {
	it.each([
		['changed effect key', 'mutation_effect_identity_invalid'],
		['unadmitted tool', 'mutation_tool_not_admitted'],
		['cancelled attempt', 'mutation_cancelled_before_dispatch']
	])('rejects %s before any downstream work', async (scenario, failureCode) => {
		const downstream = vi.fn();
		const access = vi.fn();
		const adapter = new AgenticChatDelegateTaskMutationAdapter({} as never, {
			dispatch: downstream,
			assertProjectWriteAccess: access
		});
		const input = mutationInput() as Parameters<
			AgenticChatDelegateTaskMutationAdapter['execute']
		>[0];
		if (scenario === 'changed effect key') {
			input.downstreamIdempotencyKey = 'chat-effect:another-effect';
		} else if (scenario === 'unadmitted tool') {
			input.executionInput.artifact.prepared.toolSurface = {
				version: 1,
				surfaceProfile: 'no_mutations',
				toolNames: [],
				definitions: []
			};
		} else {
			input.signal = AbortSignal.abort(new Error('cancelled'));
		}

		await expect(adapter.execute(input)).rejects.toMatchObject({
			disposition: 'known_failed',
			failureCode
		});
		expect(downstream).not.toHaveBeenCalled();
		expect(access).not.toHaveBeenCalled();
	});

	it('atomically dispatches a focused review-required Agent Run without applying changes', async () => {
		const dispatch = vi.fn(async () => dispatchReceipt());
		const assertProjectWriteAccess = vi.fn(async () => undefined);
		const adapter = new AgenticChatDelegateTaskMutationAdapter({} as never, {
			dispatch,
			assertProjectWriteAccess
		});

		await expect(adapter.execute(mutationInput())).resolves.toEqual({
			ok: true,
			run_ids: [RUN_ID],
			queue_job_id: JOB_ID,
			label: 'Reorient marketing',
			status: 'queued',
			context_type: 'project',
			project_id: PROJECT_ID,
			scope_mode: 'read_write',
			effort: 'standard',
			run_template: 'agent',
			max_cost_usd: 0.75,
			review: true,
			requires_user_action: false,
			message:
				'Dispatched background proposal agent "Reorient marketing". It can only stage changes; nothing will be applied until the user approves the resulting change set.'
		});
		expect(assertProjectWriteAccess).toHaveBeenCalledWith(USER_ID, PROJECT_ID);
		expect(dispatch).toHaveBeenCalledOnce();
		expect(dispatch).toHaveBeenCalledWith({
			p_run: expect.objectContaining({
				user_id: USER_ID,
				parent_session_id: SESSION_ID,
				project_id: PROJECT_ID,
				context_type: 'project',
				scope_mode: 'read_write',
				review_required: true,
				budgets: { max_tool_calls: 32, max_cost_usd: 0.75 }
			}),
			p_job_metadata: expect.objectContaining({
				run_id: EFFECT_ID,
				correlationId: EFFECT_ID,
				project_id: PROJECT_ID,
				review_required: true
			}),
			p_priority: 7
		});
	});

	it('starts a run that applies its changes directly when review is false', async () => {
		const receipt = dispatchReceipt();
		receipt.data.run.review_required = false;
		const dispatch = vi.fn(async () => receipt);
		const adapter = new AgenticChatDelegateTaskMutationAdapter({} as never, {
			dispatch,
			assertProjectWriteAccess: vi.fn(async () => undefined)
		});

		const input = mutationInput() as { arguments: Record<string, unknown> };
		input.arguments.review = false;
		await expect(adapter.execute(input as never)).resolves.toMatchObject({
			ok: true,
			run_ids: [RUN_ID],
			review: false
		});
		expect(dispatch).toHaveBeenCalledWith(
			expect.objectContaining({
				p_run: expect.objectContaining({ review_required: false }),
				p_job_metadata: expect.objectContaining({ review_required: false })
			})
		);
	});

	it('rejects a cross-project dispatch before access or database work', async () => {
		const dispatch = vi.fn();
		const assertProjectWriteAccess = vi.fn();
		const adapter = new AgenticChatDelegateTaskMutationAdapter({} as never, {
			dispatch,
			assertProjectWriteAccess
		});
		const input = mutationInput() as any;
		input.arguments.project_id = RUN_ID;

		await expect(adapter.execute(input)).rejects.toMatchObject({
			disposition: 'known_failed',
			failureCode: 'mutation_project_scope_mismatch'
		});
		expect(assertProjectWriteAccess).not.toHaveBeenCalled();
		expect(dispatch).not.toHaveBeenCalled();
	});

	it('fails closed on invalid budgets and uncertain atomic dispatch outcomes', async () => {
		const dispatch = vi.fn(async () => {
			throw new Error('response lost');
		});
		const adapter = new AgenticChatDelegateTaskMutationAdapter({} as never, {
			dispatch,
			assertProjectWriteAccess: vi.fn(async () => undefined)
		});
		const invalid = mutationInput() as any;
		invalid.arguments.max_cost_usd = 2;
		await expect(adapter.execute(invalid)).rejects.toMatchObject({
			disposition: 'known_failed',
			failureCode: 'mutation_arguments_not_admitted'
		});
		expect(dispatch).not.toHaveBeenCalled();

		await expect(adapter.execute(mutationInput())).rejects.toMatchObject({
			disposition: 'outcome_uncertain',
			failureCode: 'delegate_task_dispatch_uncertain'
		});
	});

	it('treats a mismatched atomic receipt as uncertain instead of claiming dispatch', async () => {
		const receipt = dispatchReceipt();
		receipt.data.run.review_required = false;
		const adapter = new AgenticChatDelegateTaskMutationAdapter({} as never, {
			dispatch: vi.fn(async () => receipt),
			assertProjectWriteAccess: vi.fn(async () => undefined)
		});

		await expect(adapter.execute(mutationInput())).rejects.toMatchObject({
			disposition: 'outcome_uncertain',
			failureCode: 'delegate_task_receipt_invalid'
		});
	});
});

// Finding 15 (AGENTIC_CHAT_TURN_EXECUTOR_AUDIT_2026-09-02): every delegate_task
// failure since 08-28 was one production turn (0fa59a3e, 2026-08-30 19:56 UTC)
// whose six dispatches all hit `column "trigger" is of type agent_run_trigger
// but expression is of type text` from create_agent_run_with_job. These tests
// replay the exact argument shapes that turn sent and pin the adapter <-> RPC
// contract so the class of defect (a p_run key the SQL never reads, or an enum
// column inserted without a cast) fails in plain vitest instead of production.
const PRODUCTION_TURN_0FA59A3E_ARGUMENT_SHAPES: ReadonlyArray<Record<string, unknown>> = [
	{
		goal: 'Stage a reviewable reorientation of the campaign toward overwhelmed solo founders.',
		label: 'Reorient campaign to solo founders',
		project_id: PROJECT_ID,
		instructions:
			'Do NOT apply or approve any changes. Stage everything as a review-required change set only.'
	},
	{
		goal: 'Stage a reviewable reorientation of the campaign toward overwhelmed solo founders.',
		project_id: PROJECT_ID,
		instructions: `Use exact UUIDs: ${RUN_ID}, ${JOB_ID}.`,
		max_cost_usd: 0.75,
		max_tool_calls: 35
	},
	{ goal: 'Stage a reviewable reorientation of the campaign.', project_id: PROJECT_ID },
	{
		goal: 'Stage a reviewable reorientation of the campaign.',
		project_id: PROJECT_ID,
		max_tool_calls: 5
	},
	{
		goal: 'Stage reviewable reorientation proposal for the campaign.',
		project_id: PROJECT_ID,
		max_cost_usd: 0.01,
		max_tool_calls: 1
	}
];

const TRIGGER_CAST_DEFECT = {
	code: '42804',
	message: 'column "trigger" is of type agent_run_trigger but expression is of type text'
};

type CapturedDispatchArgs = {
	p_run: Record<string, unknown>;
	p_job_metadata: Record<string, unknown>;
	p_priority: number;
};

async function captureDispatchArgs(args: Record<string, unknown>): Promise<CapturedDispatchArgs> {
	const captured: CapturedDispatchArgs[] = [];
	const dispatch = vi.fn(async (dispatchArgs: unknown) => {
		captured.push(dispatchArgs as CapturedDispatchArgs);
		return dispatchReceipt();
	});
	const adapter = new AgenticChatDelegateTaskMutationAdapter({} as never, {
		dispatch,
		assertProjectWriteAccess: vi.fn(async () => undefined)
	});
	const input = mutationInput() as any;
	input.arguments = { ...args };
	await adapter.execute(input);
	expect(captured).toHaveLength(1);
	return captured[0]!;
}

describe('delegate_task production regression (Finding 15, turn 0fa59a3e)', () => {
	it.each(PRODUCTION_TURN_0FA59A3E_ARGUMENT_SHAPES.map((shape, index) => [index + 1, shape]))(
		'dispatches production argument shape %i with a typed chat trigger',
		async (_index, shape) => {
			const { p_run, p_job_metadata, p_priority } = await captureDispatchArgs(shape);
			expect(p_run.trigger).toBe('chat');
			expect(p_job_metadata.trigger).toBe('chat');
			expect(p_run.context_type).toBe('project');
			expect(p_run.scope_mode).toBe('read_write');
			expect(p_run.review_required).toBe(true);
			expect(p_run.project_id).toBe(PROJECT_ID);
			expect(p_run.budgets).toEqual({
				max_tool_calls: shape.max_tool_calls ?? 30,
				max_cost_usd: shape.max_cost_usd ?? 0.5
			});
			expect(p_priority).toBe(7);
		}
	);

	it('reports the enum cast defect as a non-retryable backend contract mismatch', async () => {
		const dispatch = vi.fn(async () => ({ data: null, error: TRIGGER_CAST_DEFECT }));
		const adapter = new AgenticChatDelegateTaskMutationAdapter({} as never, {
			dispatch,
			assertProjectWriteAccess: vi.fn(async () => undefined)
		});
		const input = mutationInput() as any;
		input.arguments = { ...PRODUCTION_TURN_0FA59A3E_ARGUMENT_SHAPES[1] };

		await expect(adapter.execute(input)).rejects.toMatchObject({
			disposition: 'known_failed',
			failureCode: 'delegate_task_backend_contract_mismatch',
			message: expect.stringMatching(
				/42804: column "trigger" is of type agent_run_trigger[\s\S]*retrying with different arguments will not help[\s\S]*Do not call delegate_task again/
			)
		});
		expect(dispatch).toHaveBeenCalledOnce();
	});

	it('classifies dispatch errors by SQLSTATE class, not by message wording', () => {
		const contract = [
			TRIGGER_CAST_DEFECT,
			{
				code: '42883',
				message:
					'function public.create_agent_run_with_job(jsonb, jsonb, integer) does not exist'
			},
			{
				code: '42703',
				message: 'column "source_decision" of relation "agent_runs" does not exist'
			},
			{ code: '42P01', message: 'relation "public.agent_runs" does not exist' },
			{
				code: 'PGRST202',
				message:
					'Could not find the function public.create_agent_run_with_job in the schema cache'
			}
		];
		for (const error of contract) {
			expect(classifyDispatchError(error), error.code).toMatchObject({
				disposition: 'known_failed',
				failureCode: 'delegate_task_backend_contract_mismatch'
			});
		}
		expect(
			classifyDispatchError({
				code: 'P0001',
				message: 'agent_run_limit_exceeded: user already has 3 active agent runs'
			})
		).toMatchObject({ failureCode: 'delegate_task_capacity_exhausted' });
		expect(
			classifyDispatchError({
				code: 'P0001',
				message: 'Agent Run slots are reserved by active deep research'
			})
		).toMatchObject({ failureCode: 'delegate_task_capacity_exhausted' });
		expect(
			classifyDispatchError({
				code: '23505',
				message: 'duplicate key value violates unique constraint'
			})
		).toMatchObject({
			failureCode: 'delegate_task_dispatch_failed',
			message: 'duplicate key value violates unique constraint'
		});
		expect(classifyDispatchError({})).toMatchObject({
			failureCode: 'delegate_task_dispatch_failed',
			message: 'Agent Run dispatch failed'
		});
	});
});

describe('delegate_task <-> create_agent_run_with_job contract', () => {
	const MIGRATIONS_DIR = fileURLToPath(new URL('../../../supabase/migrations/', import.meta.url));
	const DATABASE_TYPES_PATH = fileURLToPath(
		new URL('../../../packages/shared-types/src/database.types.ts', import.meta.url)
	);
	const FUNCTION_SIGNATURE = /CREATE OR REPLACE FUNCTION public\.create_agent_run_with_job\(/;

	function latestAtomicDispatchFunction(): { file: string; body: string } {
		const candidates = readdirSync(MIGRATIONS_DIR)
			.filter((file) => file.endsWith('.sql'))
			.sort()
			.filter((file) => FUNCTION_SIGNATURE.test(readFileSync(MIGRATIONS_DIR + file, 'utf8')));
		expect(candidates.length, 'no migration defines create_agent_run_with_job').toBeGreaterThan(
			0
		);
		const file = candidates[candidates.length - 1]!;
		const sql = readFileSync(MIGRATIONS_DIR + file, 'utf8');
		const start = sql.search(FUNCTION_SIGNATURE);
		const end = sql.indexOf('$$;', sql.indexOf('AS $$', start));
		return { file, body: sql.slice(start, end) };
	}

	function agentRunsEnumColumns(): Map<string, string> {
		const source = readFileSync(DATABASE_TYPES_PATH, 'utf8');
		const rowStart = source.indexOf('agent_runs: {');
		const rowEnd = source.indexOf('Insert: {', rowStart);
		const row = source.slice(rowStart, rowEnd);
		const columns = new Map<string, string>();
		for (const match of row.matchAll(/(\w+): Database\["public"\]\["Enums"\]\["(\w+)"\]/g)) {
			columns.set(match[1]!, match[2]!);
		}
		return columns;
	}

	it('sends exactly the p_run keys the deployed RPC reads', async () => {
		const { file, body } = latestAtomicDispatchFunction();
		const readBySql = new Set(
			[...body.matchAll(/p_run\s*(?:->>|->|\?)\s*'([a-z_]+)'/g)].map((match) => match[1]!)
		);
		const { p_run } = await captureDispatchArgs(PRODUCTION_TURN_0FA59A3E_ARGUMENT_SHAPES[0]!);
		const sentByAdapter = new Set(Object.keys(p_run));
		expect([...sentByAdapter].sort(), `p_run keys vs ${file}`).toEqual([...readBySql].sort());
	});

	it('casts every enum column of agent_runs that the RPC reads from p_run', () => {
		const { file, body } = latestAtomicDispatchFunction();
		const enumColumns = agentRunsEnumColumns();
		expect(enumColumns.get('trigger'), 'agent_runs.trigger enum in generated types').toBe(
			'agent_run_trigger'
		);
		for (const [column, enumName] of enumColumns) {
			const readFromJson = new RegExp(`p_run\\s*->>\\s*'${column}'`).test(body);
			if (!readFromJson) continue;
			expect(body, `${file}: ${column} must be cast to public.${enumName}`).toMatch(
				new RegExp(`\\(p_run\\s*->>\\s*'${column}'\\)::public\\.${enumName}`)
			);
		}
	});
});

describe('delegate_task with a schedule (scheduled jobs, 2026-12-03)', () => {
	// Thursday 2026-12-03 15:00 UTC = 10:00 in New York.
	const NOW = new Date('2026-12-03T15:00:00.000Z');

	function store(overrides: Partial<Record<'timezone' | 'count', unknown>> = {}) {
		const inserted: unknown[] = [];
		return {
			inserted,
			store: {
				userTimezone: vi.fn(
					async () => (overrides.timezone as string) ?? 'America/New_York'
				),
				enabledScheduleCount: vi.fn(async () => (overrides.count as number) ?? 0),
				insert: vi.fn(async (row: unknown) => {
					inserted.push(row);
					return true;
				})
			}
		};
	}

	function scheduledInput(schedule: unknown) {
		const input = mutationInput() as { arguments: Record<string, unknown> };
		input.arguments = {
			goal: 'Check example.com/pricing and update the Pricing notes doc with any changes',
			label: 'Weekly pricing check',
			project_id: PROJECT_ID,
			instructions: 'Visit https://example.com/pricing. Update document d-1 with changes.',
			schedule
		};
		return input as never;
	}

	it('saves "every Monday at 9" as a weekly job in the user timezone and starts nothing now', async () => {
		const dispatch = vi.fn();
		const { store: scheduledJobs, inserted } = store();
		const adapter = new AgenticChatDelegateTaskMutationAdapter({} as never, {
			dispatch,
			assertProjectWriteAccess: vi.fn(async () => undefined),
			scheduledJobs,
			now: () => NOW
		});

		const receipt = await adapter.execute(
			scheduledInput({ frequency: 'weekly', day_of_week: 1, time_of_day: '09:00' })
		);

		expect(dispatch).not.toHaveBeenCalled();
		expect(inserted).toEqual([
			expect.objectContaining({
				id: EFFECT_ID,
				user_id: USER_ID,
				project_id: PROJECT_ID,
				context_type: 'project',
				scope_mode: 'read_write',
				review_required: true,
				schedule_enabled: true,
				schedule_frequency: 'weekly',
				schedule_day_of_week: 1,
				schedule_time_of_day: '09:00:00',
				schedule_timezone: 'America/New_York',
				// Monday 2026-12-07 09:00 EST
				next_run_at: '2026-12-07T14:00:00.000Z',
				source_session_id: SESSION_ID
			})
		]);
		expect(receipt).toMatchObject({
			ok: true,
			scheduled: true,
			status: 'scheduled',
			when: 'every Monday at 9:00 AM',
			next_run_local: 'Mon, Dec 7, 9:00 AM'
		});
	});

	it('saves a job that updates the project on its own when the person said so', async () => {
		const { store: scheduledJobs, inserted } = store();
		const adapter = new AgenticChatDelegateTaskMutationAdapter({} as never, {
			dispatch: vi.fn(),
			assertProjectWriteAccess: vi.fn(async () => undefined),
			scheduledJobs,
			now: () => NOW
		});
		const input = scheduledInput({
			frequency: 'weekly',
			day_of_week: 1,
			time_of_day: '09:00'
		}) as {
			arguments: Record<string, unknown>;
		};
		input.arguments.review = false;

		const receipt = await adapter.execute(input as never);

		expect(inserted).toEqual([expect.objectContaining({ review_required: false })]);
		expect(receipt).toMatchObject({ review: false });
		expect(String((receipt as { message: string }).message)).toContain(
			'applies its changes without asking first'
		);
	});

	it('keeps approval on when review is left out, and refuses a review that is not true or false', async () => {
		const { store: scheduledJobs, inserted } = store();
		const adapter = new AgenticChatDelegateTaskMutationAdapter({} as never, {
			dispatch: vi.fn(),
			assertProjectWriteAccess: vi.fn(async () => undefined),
			scheduledJobs,
			now: () => NOW
		});
		await adapter.execute(scheduledInput({ frequency: 'daily', time_of_day: '09:00' }));
		expect(inserted).toEqual([expect.objectContaining({ review_required: true })]);

		const input = scheduledInput({ frequency: 'daily', time_of_day: '09:00' }) as {
			arguments: Record<string, unknown>;
		};
		input.arguments.review = 'no';
		await expect(adapter.execute(input as never)).rejects.toMatchObject({
			disposition: 'known_failed',
			failureCode: 'mutation_arguments_not_admitted'
		});
		expect(inserted).toHaveLength(1);
	});

	it('saves a one-time check-back for a later day', async () => {
		const { store: scheduledJobs, inserted } = store();
		const adapter = new AgenticChatDelegateTaskMutationAdapter({} as never, {
			dispatch: vi.fn(),
			assertProjectWriteAccess: vi.fn(async () => undefined),
			scheduledJobs,
			now: () => NOW
		});

		await adapter.execute(
			scheduledInput({ frequency: 'once', date: '2026-12-05', time_of_day: '16:30' })
		);

		expect(inserted[0]).toMatchObject({
			schedule_frequency: 'once',
			schedule_day_of_week: null,
			next_run_at: '2026-12-05T21:30:00.000Z'
		});
	});

	it('places "in 4 minutes" on the server clock and says how far off it is', async () => {
		// Live check 2026-12-03: asked for "about 4 minutes from now", the model read the
		// UTC hour as local time and saved a run 5 hours late. Relative runs avoid that.
		const { store: scheduledJobs, inserted } = store();
		const adapter = new AgenticChatDelegateTaskMutationAdapter({} as never, {
			dispatch: vi.fn(),
			assertProjectWriteAccess: vi.fn(async () => undefined),
			scheduledJobs,
			now: () => NOW
		});

		const receipt = await adapter.execute(scheduledInput({ frequency: 'once', in_minutes: 4 }));

		expect(inserted[0]).toMatchObject({
			schedule_frequency: 'once',
			// 10:04 in New York
			schedule_time_of_day: '10:04:00',
			next_run_at: '2026-12-03T15:04:00.000Z'
		});
		expect(receipt).toMatchObject({
			runs_in: 'in 4 minutes',
			next_run_local: 'Thu, Dec 3, 10:04 AM'
		});
	});

	it('says how far off a dated run is, so a wrong hour shows', async () => {
		const { store: scheduledJobs } = store();
		const adapter = new AgenticChatDelegateTaskMutationAdapter({} as never, {
			dispatch: vi.fn(),
			assertProjectWriteAccess: vi.fn(async () => undefined),
			scheduledJobs,
			now: () => NOW
		});
		const receipt = await adapter.execute(
			scheduledInput({ frequency: 'once', date: '2026-12-03', time_of_day: '15:04' })
		);
		expect(receipt).toMatchObject({ runs_in: 'in 5 hours 4 minutes' });
	});

	it.each([
		['in_minutes on a repeating job', { frequency: 'daily', in_minutes: 30 }],
		['in_minutes under two', { frequency: 'once', in_minutes: 1 }],
		['a fractional in_minutes', { frequency: 'once', in_minutes: 2.5 }],
		[
			'a time already past today',
			{ frequency: 'once', date: '2026-12-03', time_of_day: '08:00' }
		],
		['a weekly job with no day', { frequency: 'weekly', time_of_day: '09:00' }],
		['a one-time job with no day', { frequency: 'once', time_of_day: '09:00' }],
		['a made-up date', { frequency: 'once', date: '2026-02-30', time_of_day: '09:00' }],
		['a 12-hour time', { frequency: 'daily', time_of_day: '9am' }]
	])('refuses %s so the model can correct it', async (_name, schedule) => {
		const { store: scheduledJobs } = store();
		const adapter = new AgenticChatDelegateTaskMutationAdapter({} as never, {
			dispatch: vi.fn(),
			assertProjectWriteAccess: vi.fn(async () => undefined),
			scheduledJobs,
			now: () => NOW
		});

		await expect(adapter.execute(scheduledInput(schedule))).rejects.toMatchObject({
			disposition: 'known_failed',
			failureCode: 'mutation_arguments_not_admitted'
		});
		expect(scheduledJobs.insert).not.toHaveBeenCalled();
	});

	it('refuses a new job once 25 are switched on', async () => {
		const { store: scheduledJobs } = store({ count: 25 });
		const adapter = new AgenticChatDelegateTaskMutationAdapter({} as never, {
			dispatch: vi.fn(),
			assertProjectWriteAccess: vi.fn(async () => undefined),
			scheduledJobs,
			now: () => NOW
		});

		await expect(
			adapter.execute(scheduledInput({ frequency: 'daily', time_of_day: '07:00' }))
		).rejects.toMatchObject({ failureCode: 'delegate_task_schedule_limit' });
		expect(scheduledJobs.insert).not.toHaveBeenCalled();
	});

	it('still checks project write access before saving', async () => {
		const { store: scheduledJobs } = store();
		const adapter = new AgenticChatDelegateTaskMutationAdapter({} as never, {
			dispatch: vi.fn(),
			assertProjectWriteAccess: vi.fn(async () => {
				throw new Error('Viewer only');
			}),
			scheduledJobs,
			now: () => NOW
		});

		await expect(
			adapter.execute(scheduledInput({ frequency: 'daily', time_of_day: '07:00' }))
		).rejects.toMatchObject({ failureCode: 'delegate_task_access_denied' });
		expect(scheduledJobs.insert).not.toHaveBeenCalled();
	});
});
