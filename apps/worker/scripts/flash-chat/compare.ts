import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
	DEEPSEEK_V41_FLASH_MODEL,
	DEEPSEEK_V41_FLASH_CANONICAL,
	DEEPSEEK_V41_FLASH_1214_MODEL,
	DEEPSEEK_V41_FLASH_1214_CANONICAL
} from '@buildos/smart-llm';
import { AgenticChatPendingEffectsRegistry } from '../../src/workers/agentic-chat/effects/pending-effects';
import { AgenticChatOpenRouterClient } from '../../src/workers/agentic-chat/provider/openrouter-client';
import type {
	AgenticChatProviderDispatchReceiptV1,
	AgenticChatTurnProviderMessageV1
} from '../../src/workers/agentic-chat/provider/contracts';
import {
	appendToolCallDelta,
	completeToolCalls,
	createToolCallAccumulator
} from '../../src/workers/agentic-chat/provider/stream-tool-calls';
import { newFixture, project, system, tools, type Scenario } from './fixture';

export const arms = [
	{ model: DEEPSEEK_V41_FLASH_MODEL, canonical: DEEPSEEK_V41_FLASH_CANONICAL },
	{ model: DEEPSEEK_V41_FLASH_1214_MODEL, canonical: DEEPSEEK_V41_FLASH_1214_CANONICAL }
] as const;
// Both snapshots have a ZDR tool endpoint on Relace. Crusoe refused 10 of 17 requests for
// the 1214 snapshot on 2026-12-14 (HTTP 429), so no case could finish there.
export const provider = 'relace/prime';
export const repeats = 2;
export const maxRounds = 4;
export const priceCeiling = { prompt: 0.3, completion: 1.2, request: 0 };

export async function runCase(
	arm: (typeof arms)[number],
	scenario: Scenario,
	apiKey: string,
	fetchImpl = fetch
) {
	const fixture = newFixture();
	const receipts: AgenticChatProviderDispatchReceiptV1[] = [];
	const hosts: (string | null)[] = [];
	const pendingEffects = new AgenticChatPendingEffectsRegistry();
	const client = new AgenticChatOpenRouterClient(
		{
			usage: {
				observe(observation) {
					hosts.push(observation.provider);
				}
			},
			pendingEffects
		},
		{
			routes: [
				{
					id: 'openrouter',
					kind: 'openrouter',
					model: arm.model,
					apiKey,
					baseUrl: 'https://openrouter.ai/api/v1',
					providerRouting: { only: [provider], allow_fallbacks: false }
				}
			],
			appName: 'BuildOS Flash chat comparison',
			httpReferer: 'https://build-os.com',
			fetchImpl
		}
	);
	const messages: AgenticChatTurnProviderMessageV1[] = [{ role: 'system', content: system }];
	const sessionId = randomUUID();
	const answers: string[] = [];
	const trace: { turn: number; round: number; name: string; arguments: string }[] = [];
	const failures: string[] = [];
	const started = performance.now();
	let requests = 0;
	for (const [turn, prompt] of scenario.messages.entries()) {
		const turnRunId = randomUUID();
		const before = fixture.writes.length;
		messages.push({ role: 'user', content: prompt });
		try {
			const signal = AbortSignal.timeout(120_000);
			for (let round = 1; round <= maxRounds; round++) {
				const calls = createToolCallAccumulator();
				let answer = '';
				let finishedReason: string | undefined;
				for await (const event of client.stream({
					messages,
					tools,
					toolChoice: 'auto',
					userId: sessionId,
					sessionId,
					turnRunId,
					streamRunId: turnRunId,
					clientTurnId: turnRunId,
					contextType: 'project',
					entityId: project,
					projectId: project,
					queueJobId: turnRunId,
					processingToken: turnRunId,
					executionGeneration: 1,
					passRole: 'acting',
					providerRound: round === 1 ? 'initial' : 'synthesis',
					logicalProviderRound: round,
					allowSlowStreamRecovery: true,
					signal,
					dispatchGate: {
						providerMaxPrice: priceCeiling,
						async admit() {
							requests++;
							return {
								settle(receipt) {
									receipts.push(receipt);
								}
							};
						}
					}
				})) {
					if (event.type === 'error') throw new Error(event.error);
					if (event.type === 'tool_call') appendToolCallDelta(calls, event.toolCall);
					if (event.type === 'text') answer += event.content;
					if (event.type === 'done') finishedReason = event.finishedReason;
				}
				const completed = completeToolCalls(calls, tools, { finishedReason });
				if (completed.length === 0) {
					if (finishedReason !== 'stop' || !answer.trim())
						throw new Error('Incomplete final answer');
					answers.push(answer);
					messages.push({ role: 'assistant', content: answer });
					break;
				}
				messages.push({
					role: 'assistant',
					content: answer,
					tool_calls: completed.map((call) => ({
						id: call.id,
						type: 'function',
						function: { name: call.name, arguments: call.canonicalProviderArguments }
					}))
				});
				for (const call of completed) {
					trace.push({
						turn: turn + 1,
						round,
						name: call.name,
						arguments: call.canonicalProviderArguments
					});
					messages.push({
						role: 'tool',
						tool_call_id: call.id,
						content: JSON.stringify(fixture.run(call.name, call.arguments))
					});
				}
				if (round === maxRounds) throw new Error('Exceeded provider round limit');
			}
		} catch (error) {
			failures.push(error instanceof Error ? error.message : String(error));
			break;
		} finally {
			if (!(await pendingEffects.drain(turnRunId, 5_000)))
				failures.push('Usage observation timed out');
		}
		const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
		if (
			!isDeepStrictEqual(
				fixture.writes.slice(before).sort(byId),
				[...scenario.writes[turn]!].sort(byId)
			)
		)
			failures.push(`Turn ${turn + 1} saved different edits than requested`);
		if (turn === 0 && scenario.details && !fixture.details.includes(scenario.details))
			failures.push('Skipped required task details');
	}
	failures.push(...fixture.errors);
	if (
		!requests ||
		receipts.length !== requests ||
		hosts.length !== requests ||
		hosts.some((host) => host?.toLowerCase() !== provider.split('/')[0]) ||
		receipts.some(
			(r) => r.usage?.modelUsed !== arm.model && r.usage?.modelUsed !== arm.canonical
		)
	)
		failures.push('Missing or unexpected provider/model receipt');
	const costs = receipts.map((r) => r.usage?.costUsd);
	const costUsd =
		receipts.length === requests &&
		requests > 0 &&
		costs.every((cost): cost is number => typeof cost === 'number')
			? costs.reduce((sum, cost) => sum + cost, 0)
			: null;
	return {
		scenario: scenario.id,
		model: arm.model,
		passed: failures.length === 0,
		failures,
		ms: Math.round(performance.now() - started),
		requests,
		costUsd,
		trace,
		writes: fixture.writes,
		answers,
		review: scenario.review,
		hosts,
		receipts
	};
}
