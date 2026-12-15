const { randomUUID: uuid } = require('node:crypto');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { world, selector, actorId } = require('./world.cjs');
function runtime(root) {
	const load = createRequire(resolve(root, 'apps/worker/package.json'));
	const get = (f) => load('./src/workers/agentic-chat/' + f + '.ts');
	const { AgenticChatTurnProviderAdapter } = get('provider/turn-provider');
	const { AgenticChatProviderCapacity } = get('provider/provider-capacity');
	const { JevToolSelector } = get('provider/jev-tool-selector');
	const { ALL_AGENTIC_CHAT_MUTATION_CAPABILITIES_V1 } = get('mutations/tool-catalog');
	const { enforceAgenticChatTerminalTextIntegrityV1 } = get('turn/terminal-text-integrity');
	const loop = load('@buildos/agentic-chat-runtime/loop');
	const path = load.resolve('@buildos/agentic-chat-runtime/loop');
	assert.equal(path, resolve(root, 'packages/agentic-chat-runtime/src/loop/index.ts'));
	assert(require.cache[resolve(root, 'packages/agentic-chat-runtime/src/loop/write-ledger.ts')]);
	console.log('Runtime', path);
	return {
		AgenticChatTurnProviderAdapter,
		AgenticChatProviderCapacity,
		JevToolSelector,
		ALL_AGENTIC_CHAT_MUTATION_CAPABILITIES_V1,
		enforceAgenticChatTerminalTextIntegrityV1,
		load,
		loop
	};
}
function input(t, row, previous, db) {
	const { artifact, requestPayload } = structuredClone(t.admission);
	const { streamRunId, clientTurnId } = requestPayload;
	if (previous) {
		const history = (role, content) => ({
			role,
			content,
			toolCalls: [],
			toolCallId: null,
			sourceMessageId: uuid()
		});
		artifact.history = [
			history('user', previous.message),
			...(previous.answer ? [history('assistant', previous.answer)] : [])
		];
		const p = artifact.prepared;
		p.historyState.rawHistoryCount = p.historyState.historyForModelCount =
			artifact.history.length;
		// Drop outdated admission lines for rows updated since the snapshot. Reads see the new rows.
		for (const task of db.onto_tasks) {
			if (
				previous.results.some(
					(r) =>
						r.success &&
						r.tool_name === 'update_onto_task' &&
						r.result.task_id === task.id
				)
			) {
				p.systemPrompt = p.systemPrompt
					.split('\n')
					.filter((line) => !line.includes('task_id: ' + task.id))
					.join('\n');
			}
		}
	}
	const now = artifact.createdAt;
	return {
		claim: {
			outcome: 'claimed',
			executionMayStart: true,
			turnRunId: row.runId,
			queueJobId: uuid(),
			sessionId: 'd2000000-0000-4000-8000-000000000001',
			userId: actorId,
			correlationId: uuid(),
			executionGeneration: 1,
			status: 'running',
			inputArtifactId: uuid(),
			userMessageId: uuid()
		},
		streamRunId,
		clientTurnId,
		requestPayload,
		artifact,
		timingBaseline: {
			admittedAt: now,
			startedAt: now,
			workerStartedAt: now,
			executionStartedAt: null,
			historyCutoffAt: now,
			requestPrewarmedContext: false,
			cacheSource: 'not_requested',
			cacheAgeSeconds: null,
			historyStrategy: 'raw_history',
			historyCompressed: false,
			rawHistoryCount: artifact.history.length,
			historyForModelCount: artifact.history.length,
			preparedPromptId: null,
			preparedPromptHit: false,
			preparedPromptMissReason: null,
			preparedSurfaceProfile: null
		}
	};
}
function feedback(step, rt, db, row) {
	const { providerToolCallId: id, toolName: name, arguments: args } = step;
	const base = { providerToolCallId: id, toolName: name, arguments: args };
	row.calls.push({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
	const mutation = step.type === 'mutating_tool';
	try {
		let execution = step.memoServed;
		if (!execution) {
			let result;
			if (rt.loop.isAgenticChatStandardControlToolNameV1(name)) {
				const control = rt.loop.executeAgenticChatStandardControlToolV1(base);
				if (!control.success) throw Error(control.error);
				result = control.result;
			} else result = db.execute(name, args, row);
			execution = {
				result,
				executionTimeMs: 1,
				tokensConsumed: null,
				affectedEntities: [],
				toolCategory: mutation ? 'ontology_action' : 'utility',
				resultCount: 1,
				zeroResult: false,
				requiresUserAction: !!result?.requires_user_action
			};
		}
		row.results.push({
			tool_name: name,
			tool_call_id: id,
			success: true,
			result: structuredClone(execution.result)
		});
		return {
			...base,
			execution,
			...(mutation
				? {
						mutation: {
							effectId: uuid(),
							logicalOperationId: step.logicalOperationId,
							operationName: step.operationName,
							replayed: false
						}
					}
				: {})
		};
	} catch (e) {
		const error = String(e);
		row.results.push({
			tool_name: name,
			tool_call_id: id,
			success: false,
			result: null,
			error
		});
		return {
			...base,
			failure: {
				kind: 'known_execution_failure',
				error,
				toolCategory: null,
				modelPayload: { error }
			}
		};
	}
}
async function turn({ rt, s, rep, arm, idx, previous, tables, invoke }) {
	const start = Date.now(),
		t = s.turns[idx],
		db = world(tables, rt.load);
	const row = {
		arm,
		rep,
		id: s.id,
		number: s.number,
		idx,
		runId: uuid(),
		projectId: t.admission.requestPayload.context.projectId,
		message: t.message,
		passes: [],
		calls: [],
		results: [],
		unsupported: [],
		invalid: [],
		finished: false,
		finish: 'incomplete',
		answer: ''
	};
	const client = (lane) => ({
		async *stream(req) {
			const pass = {
				lane,
				role: req.passRole,
				choice: req.toolChoice,
				tools: (req.tools ?? []).map((t) => t.function.name)
			};
			row.passes.push(pass);
			const { calls, reply } = await invoke(row, pass, {
				messages: req.messages,
				tools: req.tools ?? [],
				toolChoice: req.toolChoice
			});
			pass.responses = calls;
			pass.reply = reply;
			if (calls.length)
				yield {
					type: 'tool_call',
					toolCall: calls.map(({ name, arguments: args }, index) => ({
						id: 'call_' + uuid(),
						index,
						type: 'function',
						function: { name, arguments: args }
					}))
				};
			else if (reply) yield { type: 'text', content: reply };
			yield { type: 'done', finishedReason: calls.length ? 'tool_calls' : 'stop' };
		}
	});
	let prepared;
	try {
		const executionInput = input(t, row, previous, tables);
		const adapter = new rt.AgenticChatTurnProviderAdapter(
			{
				client: client('actor'),
				semanticReviewer: client('reviewer'),
				capacity: new rt.AgenticChatProviderCapacity({ configured: true, concurrency: 1 }),
				toolSelector: selector(rt.JevToolSelector, s.number, idx, row),
				documentEditPreview: { preview: db.preview }
			},
			2000,
			12,
			rt.ALL_AGENTIC_CHAT_MUTATION_CAPABILITIES_V1
		);
		prepared = await adapter.prepare({
			executionInput,
			processingToken: uuid(),
			signal: new AbortController().signal
		});
		let stream = prepared.stream(),
			round = 1;
		while (!row.finished) {
			const results = [];
			for await (const step of stream) {
				if (step.type === 'text_delta') row.answer += step.text;
				if (step.type === 'finish') {
					row.finished = true;
					row.finish = step.finishedReason;
				}
				if (['read_tool', 'mutating_tool'].includes(step.type)) {
					if (step.validationFailure)
						row.invalid.push({ name: step.toolName, failure: step.validationFailure });
					else results.push(feedback(step, rt, db, row));
				}
			}
			if (row.finished) break;
			assert(results.length && round < 20, 'No feedback or excessive tool rounds');
			stream = prepared.continueWithToolResults({ round: ++round, results });
		}
		const final = rt.enforceAgenticChatTerminalTextIntegrityV1({
			assistantText: row.answer,
			finishedReason: row.finish,
			contextType: executionInput.requestPayload.context.type,
			toolExecutions: row.calls.map((toolCall, i) => ({ toolCall, result: row.results[i] }))
		});
		row.answer = final.assistantText;
		row.finish = final.finishedReason;
		row.guard = final.finalizationGuard;
	} catch (e) {
		row.error = String(e);
		row.finished = false;
		row.detail = e.stack?.slice(0, 900);
	} finally {
		prepared?.release();
	}
	row.tables = structuredClone(tables);
	row.ms = Date.now() - start;
	return row;
}
module.exports = { runtime, turn };
