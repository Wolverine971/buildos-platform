// apps/web/src/lib/tests/agentic-e2e/harness/attribution.test.ts
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
	WORKER_TURN_OPERATION_TYPES,
	buildWorkerTurnAttributionFromUsage,
	buildTurnAttributionFromEvents,
	classifyHarnessOutcome,
	type HarnessInterventions,
	type HarnessLlmPassAttribution
} from './attribution';

const pass: HarnessLlmPassAttribution = {
	pass: 1,
	passRole: 'initial_plan',
	requestedProfile: 'balanced',
	requestedModels: [],
	model: 'test/model',
	provider: 'test-provider',
	finishedReason: 'stop',
	streamRetryCount: 0
};

const clean: HarnessInterventions = {
	projectCreateStopRepair: false,
	gatewayMutationStopRepair: false,
	skillGateStopRepair: false,
	gatewaySchemaRepair: false,
	gatewayCreateFieldRepair: false,
	validationRepairRounds: 0,
	readLoopRepairRank: 0,
	forcedSynthesisPasses: 0,
	writeIntentCarveOut: false,
	lengthContinuations: 0,
	documentOrganizationRecovery: false,
	finalizationGuard: false,
	supervisorRecoveryDecisions: 0,
	streamRetries: 0,
	evalScaffoldVariant: null,
	evalScaffoldFingerprint: null,
	evalScaffoldConfig: null,
	evalPinnedModels: []
};

describe('classifyHarnessOutcome', () => {
	it('does not claim native success when attribution is incomplete', () => {
		expect(classifyHarnessOutcome([], clean)).toBe('unattributed');
		expect(classifyHarnessOutcome([pass], null)).toBe('unattributed');
	});

	it('classifies an intervention-free attributed turn as native', () => {
		expect(classifyHarnessOutcome([pass], clean)).toBe('native');
	});

	it('classifies model retry and repair paths as self-repaired', () => {
		expect(classifyHarnessOutcome([pass], { ...clean, gatewaySchemaRepair: true })).toBe(
			'self_repaired'
		);
		expect(classifyHarnessOutcome([pass], { ...clean, streamRetries: 1 })).toBe(
			'self_repaired'
		);
	});

	it('gives supervisor rescue precedence over self-repair', () => {
		expect(
			classifyHarnessOutcome([pass], {
				...clean,
				gatewaySchemaRepair: true,
				forcedSynthesisPasses: 1
			})
		).toBe('supervisor_rescued');
	});
});

describe('buildTurnAttributionFromEvents', () => {
	it('maps persisted route payloads into pass and intervention attribution', () => {
		const result = buildTurnAttributionFromEvents([
			{
				event_type: 'orchestration_interventions',
				sequence_index: 1,
				payload: {
					...clean,
					eval_scaffold_variant: 'no-static-catalog',
					eval_scaffold_fingerprint: 'scaffold-sha',
					eval_scaffold_config: {
						version: 1,
						variant: 'no-static-catalog'
					},
					eval_pinned_models: ['provider/model']
				}
			},
			{
				event_type: 'llm_pass_completed',
				sequence_index: 2,
				payload: {
					pass: 1,
					pass_role: 'initial_plan',
					requested_profile: 'balanced',
					requested_models: ['provider/model'],
					model: 'provider/model',
					provider: 'provider',
					finished_reason: 'stop',
					stream_retry_count: 0
				}
			}
		]);

		expect(result.outcomeClass).toBe('native');
		expect(result.passes[0]).toMatchObject({
			model: 'provider/model',
			provider: 'provider',
			passRole: 'initial_plan'
		});
		expect(result.interventions).toMatchObject({
			evalScaffoldVariant: 'no-static-catalog',
			evalScaffoldFingerprint: 'scaffold-sha',
			evalScaffoldConfig: {
				version: 1,
				variant: 'no-static-catalog'
			},
			evalPinnedModels: ['provider/model']
		});
	});
});

describe('buildWorkerTurnAttributionFromUsage', () => {
	const workerUsage = {
		id: 'worker',
		model_requested: 'test/model',
		model_used: 'test/model',
		provider: 'test-provider',
		profile: null,
		operation_type: 'agentic_chat_worker_stream',
		prompt_tokens: 10,
		completion_tokens: 2,
		total_tokens: 12,
		total_cost_usd: 0.001,
		request_started_at: '2026-09-21T00:00:00.000Z',
		request_completed_at: '2026-09-21T00:00:01.000Z'
	};
	const selectorUsage = {
		...workerUsage,
		id: 'selector',
		operation_type: 'agentic_chat_tool_selection',
		model_used: 'typesafe/jev-1.13',
		provider: 'typesafe'
	};
	it('retains attributed Jev selection alongside the acting and review passes', () => {
		const result = buildWorkerTurnAttributionFromUsage([selectorUsage, workerUsage]);
		expect(result.outcomeClass).toBe('native');
		expect(result.passes.map((pass) => pass.passRole)).toEqual([
			'agentic_chat_tool_selection',
			'agentic_chat_worker_stream'
		]);
		expect(result.passes[0]).toMatchObject({
			model: 'typesafe/jev-1.13',
			provider: 'typesafe'
		});
	});
	it('counts Jev web navigation receipts as attributed worker passes', () => {
		const navigationUsage = {
			...selectorUsage,
			id: 'navigation',
			operation_type: 'agentic_chat_web_navigation'
		};
		const result = buildWorkerTurnAttributionFromUsage([
			selectorUsage,
			workerUsage,
			navigationUsage
		]);
		expect(result.outcomeClass).toBe('native');
		expect(result.passes.map((pass) => pass.passRole)).toContain('agentic_chat_web_navigation');
	});
	it('requires a worker model pass and attribution for every selector receipt', () => {
		expect(buildWorkerTurnAttributionFromUsage([selectorUsage]).outcomeClass).toBe(
			'unattributed'
		);
		expect(
			buildWorkerTurnAttributionFromUsage([{ ...selectorUsage, provider: null }, workerUsage])
				.outcomeClass
		).toBe('unattributed');
		expect(
			buildWorkerTurnAttributionFromUsage([
				selectorUsage,
				workerUsage,
				{ ...workerUsage, operation_type: 'unexpected_pass' }
			]).outcomeClass
		).toBe('unattributed');
	});
	it('uses exact worker provider usage without requiring legacy intervention events', () => {
		const result = buildWorkerTurnAttributionFromUsage([
			{
				id: 'usage-1',
				model_requested: 'test/model',
				model_used: 'test/model',
				provider: 'test-provider',
				profile: null,
				operation_type: 'agentic_chat_worker_stream',
				prompt_tokens: 10,
				completion_tokens: 2,
				total_tokens: 12,
				total_cost_usd: 0.001,
				request_started_at: '2026-08-09T00:00:00.000Z',
				request_completed_at: '2026-08-09T00:00:01.000Z'
			}
		]);

		expect(result).toMatchObject({
			outcomeClass: 'native',
			interventions: null,
			passes: [
				{
					pass: 1,
					passRole: 'agentic_chat_worker_stream',
					model: 'test/model',
					provider: 'test-provider'
				}
			]
		});
	});

	it('fails closed for non-worker or incomplete usage attribution', () => {
		const legacyUsage = {
			id: 'usage-1',
			model_requested: 'test/model',
			model_used: 'test/model',
			provider: 'test-provider',
			profile: null,
			operation_type: 'agent_chat_stream',
			prompt_tokens: 10,
			completion_tokens: 2,
			total_tokens: 12,
			total_cost_usd: 0.001,
			request_started_at: '2026-08-09T00:00:00.000Z',
			request_completed_at: '2026-08-09T00:00:01.000Z'
		};

		expect(buildWorkerTurnAttributionFromUsage([legacyUsage]).outcomeClass).toBe(
			'unattributed'
		);
		expect(
			buildWorkerTurnAttributionFromUsage([
				{ ...legacyUsage, operation_type: 'agentic_chat_worker_stream', provider: null }
			]).outcomeClass
		).toBe('unattributed');
	});
});

describe('a worker turn that searched the web', () => {
	// The usage rows of the writer battery's product question on 2026-12-15, in the
	// order they were written: Jev picks the tools, the acting model asks for two
	// searches, a reviewer passes each, each search is charged and its results are
	// checked, the acting model visits a page (checked too) and answers.
	const row = (
		id: string,
		operation_type: string,
		model_requested: string,
		model_used: string,
		provider: string,
		total_cost_usd: number
	) => ({
		id,
		model_requested,
		model_used,
		provider,
		profile: null,
		operation_type,
		prompt_tokens: 0,
		completion_tokens: 0,
		total_tokens: 0,
		total_cost_usd,
		request_started_at: '2026-12-15T18:28:04.000Z',
		request_completed_at: '2026-12-15T18:28:05.000Z'
	});
	const jev = (id: string, operation: string, cost: number) =>
		row(id, operation, 'typesafe/jev-1.13', 'typesafe/jev-1.13-20260917', 'TypeSafe', cost);
	const acting = (id: string, cost: number) =>
		row(
			id,
			'agentic_chat_worker_stream',
			'deepseek/deepseek-v4.1-flash',
			'deepseek/deepseek-v4.1-flash',
			'CoreWeave',
			cost
		);
	const review = (id: string, cost: number) =>
		row(
			id,
			'agentic_chat_worker_stream',
			'openai/gpt-6-luna',
			'openai/gpt-6-luna',
			'Azure',
			cost
		);
	const search = (id: string) =>
		row(id, 'agentic_chat_web_search', 'serper/search', 'serper/search', 'serper', 0.001);
	const SEARCH_TURN = [
		jev('selection', 'agentic_chat_tool_selection', 0.00072311),
		acting('acting-1', 0.00171349),
		review('review-1', 0.0002159),
		search('search-1'),
		jev('check-1', 'web_content_check', 0.00003062),
		review('review-2', 0.0000769),
		search('search-2'),
		jev('check-2', 'web_content_check', 0.00002982),
		acting('acting-2', 0.00039382),
		jev('check-3', 'web_content_check', 0.00003242),
		acting('acting-3', 0.00046225)
	];

	it('is attributed: every search charge and content check names its model and provider', () => {
		const result = buildWorkerTurnAttributionFromUsage(SEARCH_TURN);
		expect(result.outcomeClass).toBe('native');
		expect(result.unattributedReason).toBeUndefined();
		expect(result.passes).toHaveLength(SEARCH_TURN.length);
		expect(result.passes.map((pass) => pass.passRole)).toEqual(
			SEARCH_TURN.map((entry) => entry.operation_type)
		);
		expect(result.passes[3]).toMatchObject({
			passRole: 'agentic_chat_web_search',
			model: 'serper/search',
			provider: 'serper'
		});
		expect(result.passes[4]).toMatchObject({
			passRole: 'web_content_check',
			model: 'typesafe/jev-1.13-20260917',
			provider: 'TypeSafe'
		});
	});

	it('still fails a search charge with no provider, and says which row', () => {
		const result = buildWorkerTurnAttributionFromUsage(
			SEARCH_TURN.map((entry) =>
				entry.id === 'search-2' ? { ...entry, provider: null as unknown as string } : entry
			)
		);
		expect(result.outcomeClass).toBe('unattributed');
		expect(result.unattributedReason).toBe(
			'1 usage row(s) name no model or provider: agentic_chat_web_search'
		);
	});

	it('still fails a row of a kind the chat worker does not write, and names the kind', () => {
		const result = buildWorkerTurnAttributionFromUsage([
			...SEARCH_TURN,
			row('other', 'agent_chat_stream', 'test/model', 'test/model', 'test-provider', 0.001)
		]);
		expect(result.outcomeClass).toBe('unattributed');
		expect(result.unattributedReason).toBe(
			'usage rows of a kind the chat worker is not known to write: agent_chat_stream'
		);
		// The rows it does know stay in the audit.
		expect(result.passes).toHaveLength(SEARCH_TURN.length);
	});

	it('still fails searches and checks with no acting model pass, and an empty turn', () => {
		expect(
			buildWorkerTurnAttributionFromUsage(
				SEARCH_TURN.filter((entry) => entry.operation_type !== 'agentic_chat_worker_stream')
			).unattributedReason
		).toBe('no acting model pass (agentic_chat_worker_stream) was recorded');
		expect(buildWorkerTurnAttributionFromUsage([]).unattributedReason).toBe(
			'no usage rows were recorded for the turn'
		);
	});
});

describe('the list of worker usage rows matches the worker', () => {
	const WORKER_SRC = fileURLToPath(
		new URL('../../../../../../worker/src/workers/', import.meta.url)
	);
	/** `operationType: 'name'` literals and `NAME_OPERATION = 'name'` constants in a source file. */
	const operationNames = (source: string) => [
		...[...source.matchAll(/operationType:\s*'([a-z0-9_]+)'/g)].map((match) => match[1]!),
		...[...source.matchAll(/_OPERATION\s*=\s*'([a-z0-9_]+)'/g)].map((match) => match[1]!)
	];
	const chatWorkerFiles = (
		readdirSync(`${WORKER_SRC}agentic-chat`, { recursive: true }) as string[]
	)
		.filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
		.map((name) => `${WORKER_SRC}agentic-chat/${name}`);

	it('lists every kind of usage row the chat worker code can write', () => {
		const written = new Set([
			...chatWorkerFiles.flatMap((file) => operationNames(readFileSync(file, 'utf8'))),
			// The chat tools run the shared check on fetched web text.
			...operationNames(readFileSync(`${WORKER_SRC}agent-run/webContentCheck.ts`, 'utf8'))
		]);
		expect(written.size).toBeGreaterThan(10);
		expect([...written].sort()).toEqual([...WORKER_TURN_OPERATION_TYPES].sort());
	});
});
