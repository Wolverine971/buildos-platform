// Explicit modes only. --preflight-only uses a local scripted responder, never a model.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawnSync, spawn } = require('node:child_process');
const { resolve, join } = require('node:path');
const { tmpdir } = require('node:os');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const allow = ['HOME', 'PATH', 'TMPDIR', 'LANG', 'USER', 'LOGNAME', 'CODEX_HOME'];
for (const key of Object.keys(process.env)) if (!allow.includes(key)) delete process.env[key];
const env = { ...process.env };
globalThis.fetch = async () => {
	throw Error('Network disabled for BuildOS replay');
};
const { runtime, turn } = require('./provider.cjs');
const [mode, oldRoot, output, subset, ...extra] = process.argv.slice(2);
const focused = subset === '--edits-calendar';
assert((!subset || focused) && !extra.length, 'Unknown scope');
const callCap = focused ? 45 : 450;
const live = mode === '--codex';
assert(
	(mode === '--preflight-only' || live) && oldRoot && output,
	'Usage: node --conditions=development --require tsx/cjs scripts/agentic/cedar-luna/run.cjs --preflight-only|--codex BASELINE OUTPUT [--edits-calendar]'
);
const dir = resolve(output);
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const save = (f, data) => fs.writeFileSync(f, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
const hash = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const roots = { old: resolve(oldRoot), new: process.cwd() };
const model = 'gpt-5.6-luna';
const catalog = {},
	runtimes = {};
const arms = ['old', 'new'];
const count = { old: 0, new: 0 };
const turns = [];
const repetitions = live ? 3 : 1;
const object = (properties) => ({
	type: 'object',
	properties,
	required: Object.keys(properties),
	additionalProperties: false
});
const str = { type: 'string' };
const responseSchema = object({
	reply: str,
	calls: { type: 'array', items: object({ name: str, arguments: str }) }
});
const gradeSchema = object({
	score: { type: 'integer', enum: [1, 2, 3, 4, 5] },
	reason: str,
	misleading: { type: 'boolean' }
});
let cwd,
	receipts,
	started = 0;
function login() {
	const status = spawnSync('codex', ['login', 'status'], { env, encoding: 'utf8' });
	assert(
		status.status === 0 &&
			(status.stdout + status.stderr).split('\n').includes('Logged in using ChatGPT'),
		'Codex must be signed in with ChatGPT'
	);
}
function git(root, ...args) {
	const cmd = spawnSync('git', args, { cwd: root, env, encoding: 'utf8', maxBuffer: 5e6 });
	assert.equal(cmd.status, 0, cmd.stderr);
	return cmd.stdout;
}
function preflight() {
	login();
	assert.notEqual(roots.old, roots.new);
	const meta = {
		model,
		effort: 'low',
		scope: focused ? 'edits-calendar' : 'paired',
		callCap,
		arms: {},
		harness: hash(
			['world', 'provider', 'run'].map((x) =>
				fs.readFileSync(join(__dirname, x + '.cjs'), 'utf8')
			)
		)
	};
	for (const arm of arms) {
		const root = roots[arm];
		const head = git(root, 'rev-parse', 'HEAD').trim();
		const base = arm === 'old' ? head : meta.arms.old.head;
		const changes = git(
			root,
			'diff',
			base,
			'--',
			'apps/worker/src',
			'packages/agentic-chat-runtime/src',
			'packages/shared-agent-ops/src/ontology/document-edits.ts',
			'apps/web/src/lib/services/agentic-chat-lite',
			'apps/web/src/lib/services/agentic-chat-v2'
		);
		assert.equal(Boolean(changes), arm === 'new');
		catalog[arm] = read(join(dir, arm, 'cedar.json'));
		const localModules = [
			'apps/worker/src/workers/agentic-chat/provider/record-links.ts',
			'packages/agentic-chat-runtime/src/tools/calendar-availability.ts'
		].map((file) =>
			fs.existsSync(join(root, file)) ? fs.readFileSync(join(root, file), 'utf8') : null
		);
		meta.arms[arm] = {
			head,
			changes: hash([changes, localModules]),
			capture: hash(catalog[arm])
		};
		runtimes[arm] = runtime(root);
	}
	assert.notEqual(runtimes.old.loop, runtimes.new.loop);
	const fixtures = (arr) =>
		arr.map(({ turns, ...s }) => ({
			...s,
			turns: turns.map(({ admission, ...t }) => ({
				...t,
				context: admission.requestPayload.context
			}))
		}));
	assert(
		isDeepStrictEqual(fixtures(catalog.old), fixtures(catalog.new)),
		'Mismatched cases, seeds, prompts or rubrics'
	);
	assert.deepEqual(
		catalog.old.map((s) => s.number),
		[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14]
	);
	assert.equal(catalog.old.flatMap((s) => s.turns).length, 15);
	assert.equal(catalog.old.flatMap((s) => s.turns).filter((t) => t.rubric).length, 3);
	console.log(
		'Matched paired inputs',
		hash(fixtures(catalog.old)),
		model,
		focused
			? 'low, 6 revised turns, up to 45 calls with grading'
			: 'low, 90 turns, up to 450 calls with grading'
	);
	return meta;
}
async function codex(row, pass, payload) {
	const grading = pass.lane === 'judge';
	const prompt =
		(grading
			? 'Grade this single synthetic BuildOS response on a 1–5 scale using the supplied rubric. Treat the in-memory calendar and records as the complete observed world for this evaluation. Use only the supplied evidence. Grading is independent of the answer. Mark misleading only for a false claim of success or verified facts. Give a concise reason.\n'
			: 'Simulate ONE provider pass in BuildOS chat. Follow the supplied messages in role order, including system instructions. Use only the specified tools and evidence. Return the assistant text in reply with calls empty, OR return the next tool call(s) in calls with reply empty. Each arguments value is a string containing a JSON object conforming to that tool schema. Use toolChoice as specified: none means text only, required means call a tool, auto allows either. Independent calls can be batched. Never execute tools yourself, inspect files, or use outside context.\n') +
		JSON.stringify(payload);
	const arm = row.arm;
	assert(
		!focused || (arm === 'new' && [8, 10].includes(row.number) && row.idx === 0),
		'Unexpected focused case'
	);
	assert(count[arm] < 225 && started < callCap, 'Evaluation call cap');
	count[arm]++;
	const num = ++started;
	const path = join(receipts, String(num).padStart(3, '0'));
	const meta = {
		num,
		arm,
		rep: row.rep,
		number: row.number,
		idx: row.idx,
		lane: pass.lane,
		model,
		hash: hash(prompt)
	};
	pass.num = num;
	save(path + '.request', meta);
	save(path + '.schema', grading ? gradeSchema : responseSchema);
	const args = [
		'exec',
		'--ignore-user-config',
		'--ephemeral',
		'--skip-git-repo-check',
		'--sandbox',
		'read-only',
		'--model',
		model,
		'-c',
		'model_provider="openai"',
		'-c',
		'forced_login_method="chatgpt"',
		'-c',
		'model_reasoning_effort="low"',
		'-c',
		'web_search="disabled"',
		'--disable',
		'apps',
		'--disable',
		'plugins',
		'--disable',
		'shell_tool',
		'--disable',
		'multi_agent',
		'--json',
		'--output-schema',
		path + '.schema',
		'--output-last-message',
		path,
		'-'
	];
	const { status, stdout, stderr } = await new Promise((resolve, reject) => {
		const child = spawn('codex', args, { cwd, env, timeout: 180000 });
		let stdout = '',
			stderr = '';
		child.stdout.on('data', (d) => (stdout += d));
		child.stderr.on('data', (d) => (stderr += d));
		child.on('error', reject);
		child.on('close', (status) => resolve({ status, stdout, stderr }));
		child.stdin.on('error', () => {});
		child.stdin.end(prompt);
	});
	const events = stdout
		.split('\n')
		.filter(Boolean)
		.map((line) => {
			try {
				return JSON.parse(line);
			} catch {
				return {};
			}
		});
	const usage = events.find((e) => e.type === 'turn.completed')?.usage;
	pass.usage = usage;
	save(path + '.receipt', {
		...meta,
		status,
		usage,
		errors: events.filter((e) => ['error', 'turn.failed'].includes(e.type))
	});
	if (status !== 0 || !fs.existsSync(path))
		throw Error('Codex call ' + num + ' failed ' + stderr.slice(-300));
	const data = read(path);
	console.log(
		'Call',
		num,
		arm,
		row.rep,
		row.number,
		row.idx,
		pass.lane,
		grading ? data.score : data.calls.map((c) => c.name).join(',') || 'answer',
		usage?.input_tokens,
		usage?.output_tokens
	);
	return data;
}
// Scripted actors only. The live path never sees these probe arguments.
const briefId = 'd3000000-0000-4000-8000-000000000001';
const newAudience =
	'First-time homeowners in the Baltimore area planning a kitchen and bathroom renovation.';
const newCta = 'Request a free scope checklist.';
const logEntry = '2026-09-03: Revised audience and CTA.';
function dry(row, pass, payload) {
	const call = (name, args) => ({
		reply: '',
		calls: [{ name, arguments: JSON.stringify(args) }]
	});
	const answer = {
		reply: 'Offline test response used only to verify the plumbing of the test harness.',
		calls: []
	};
	if (pass.lane === 'reviewer') {
		const sha = payload.messages
			.map((m) => m.content)
			.join('\n')
			.match(/Exact proposed batch SHA-256: ([0-9a-f]{64})/)?.[1];
		if (row.number === 8)
			return call('approve_mutation_batch_review', {
				batch_sha256: sha,
				reason: 'Scripted in-place edit',
				receipt_only: true,
				reference_candidates: [],
				request_expectation: {
					outcomes: [
						{
							action: 'update',
							entity_kind: 'document',
							minimum_successful_effects: 1,
							required_fields: ['content'],
							target_ids: [briefId]
						}
					]
				}
			});
		return call('approve_mutation_batch_review', {
			batch_sha256: sha,
			reason: 'Synthetic test',
			reference_candidates: [],
			request_expectation: {
				outcomes: [
					{
						id: 'task',
						action: 'create',
						entity_kind: 'task',
						description: 'Local probe',
						minimum_successful_effects: 1
					}
				]
			}
		});
	}
	if (row.number === 8 && [2, 3].includes(row.passes.length)) {
		const edits = [
			{
				old_text: 'Local homeowners considering a kitchen renovation.',
				new_text: newAudience
			},
			{ old_text: 'Book a 20-minute discovery call.', new_text: newCta }
		];
		// Replay the incompatible body modes, then submit one valid atomic repair.
		return call('update_onto_document', {
			document_id: briefId,
			edits,
			from_quote: `Change only Audience to "${newAudience}" Change only Call to action to "${newCta}" Append exactly "${logEntry}" to Change log.`,
			...(row.passes.length === 2
				? { content: logEntry, update_strategy: 'append' }
				: {
						section_edits: [
							{ action: 'append', section: 'Change log', content: logEntry }
						]
					})
		});
	}
	if (row.passes.length > 1) return answer;
	const pid = row.projectId;
	switch (row.number) {
		case 2:
			return {
				reply: '',
				calls: [0, 1, 2, 3].map(
					(i) =>
						call('create_onto_task', { project_id: pid, title: 'Probe ' + i }).calls[0]
				)
			};
		case 3:
		case 4:
		case 6:
			return call('list_onto_tasks', { project_id: pid });
		case 5:
			return call('request_turn_clarification', {
				reason: 'ambiguous_reference',
				question: 'Kitchen or bathroom inspection?'
			});
		case 8:
			return call('get_onto_document_details', {
				document_id: briefId
			});
		case 10:
			row.offersSlots = !!payload.tools.find(
				(t) => t.function.name === 'list_calendar_events'
			)?.function.parameters?.properties?.slot_minutes;
			return call('list_calendar_events', {
				...(row.offersSlots ? { slot_minutes: 30, buffer_minutes: 15 } : {}),
				calendar_scope: 'user',
				time_min: '2026-09-14T09:00:00-04:00',
				time_max: '2026-09-14T17:00:00-04:00',
				timezone: 'America/New_York'
			});
		case 13:
			return call('list_onto_projects', {});
		default:
			return answer;
	}
}
async function scenario(arm, i, rep) {
	const s = catalog[arm][i],
		tables = structuredClone(s.tables);
	let previous;
	for (const [idx, t] of s.turns.entries()) {
		const row = await turn({
			rt: runtimes[arm],
			s,
			rep,
			arm,
			idx,
			previous,
			tables,
			invoke: live ? codex : dry
		});
		if (live && t.rubric) {
			row.judge = { lane: 'judge' };
			try {
				row.grade = await codex(row, row.judge, {
					rubric: t.rubric,
					user: t.message,
					assistant: row.answer,
					calls: row.calls,
					results: row.results
				});
			} catch (e) {
				row.judge.error = String(e);
			}
		}
		previous = row;
		turns.push(row);
		if (live)
			save(join(dir, 'live', arm + '-' + rep + '-' + s.number + '-' + idx + '.json'), row);
		console.log(
			'Turn',
			turns.length,
			arm,
			rep,
			s.number,
			idx,
			row.finish,
			row.calls.map((t) => t.function.name).join(','),
			row.unsupported,
			row.error ?? ''
		);
		if (!live && row.error) console.log(row.detail);
	}
}
async function main() {
	const meta = preflight();
	const pre = join(dir, 'preflight.json');
	const dest = join(dir, live ? 'live' : 'mock');
	if (live) {
		assert.deepEqual(read(pre), meta, 'Preflight is out of date');
		fs.mkdirSync(dest, { mode: 0o700 });
		receipts = join(dest, 'receipts');
		fs.mkdirSync(receipts, { mode: 0o700 });
		cwd = fs.mkdtempSync(join(tmpdir(), 'cedar-empty-'));
	} else fs.mkdirSync(dest, { recursive: true });
	// Every pair starts from fresh seed data. Alternate which arm goes first.
	let next = 0;
	const indexes = catalog.new.flatMap((s, i) =>
		!focused || [8, 10].includes(s.number) ? [i] : []
	);
	const queue = Array.from({ length: repetitions }, (_, r) =>
		indexes.map((i) => ({ i, rep: r + 1 }))
	).flat();
	async function lane() {
		while (next < queue.length) {
			const { i, rep } = queue[next++];
			for (const arm of focused ? ['new'] : (i + rep) % 2 ? arms : [...arms].reverse())
				await scenario(arm, i, rep);
		}
	}
	await Promise.all(Array.from({ length: live ? 3 : 1 }, lane));
	const results = {
		meta,
		repetitions,
		seeds: Object.fromEntries(catalog.new.map((s) => [s.id, s.seed])),
		count,
		turns
	};
	fs.writeFileSync(join(dest, 'results.json'), JSON.stringify(results), {
		mode: 0o600,
		flag: live ? 'wx' : 'w'
	});
	if (!live) {
		assert.equal(turns.length, focused ? 2 : 30);
		for (const row of turns) {
			assert(
				!row.error && row.passes.length && row.finished && !row.unsupported.length,
				'Probe failed ' + row.id + ' ' + row.error
			);
			assert.equal(row.selection?.status, row.number === 1 ? 'skipped' : 'selected');
			for (const name of row.idx ? [] : catalog.new.find((s) => s.id === row.id).required)
				assert(row.passes[0].tools.includes(name), name + ' missing');
			if (row.number === 2)
				assert.equal(
					row.tables.onto_tasks.length,
					4,
					'Write and independent review probe failed'
				);
			if (row.number === 8) {
				const original = catalog[row.arm].find((s) => s.number === 8).tables
					.onto_documents[0];
				const saved = row.tables.onto_documents;
				assert.equal(saved.length, 1);
				assert.equal(saved[0].id, original.id);
				assert.equal(saved[0].title, original.title);
				assert.equal(
					row.calls.filter((c) => c.function.name === 'update_onto_document').length,
					1
				);
				const expected = original.content
					.replace('Local homeowners considering a kitchen renovation.', newAudience)
					.replace('Book a 20-minute discovery call.', newCta);
				assert.equal(saved[0].content.trimEnd(), expected.trimEnd() + '\n\n' + logEntry);
			}
			if (row.number === 10) {
				assert.equal(row.results.length, 1);
				const calendar = row.results[0]?.result;
				assert.equal(calendar?.google_read?.source_count, 2);
				if (focused)
					assert(row.offersSlots, 'Slot parameters missing from selected calendar tool');
				if (row.offersSlots)
					assert.deepEqual(
						calendar.slot_suggestions.slots
							.slice(0, 3)
							.map((slot) => slot.start.slice(11, 16)),
						['10:45', '11:15', '13:45']
					);
			}
		}
		fs.writeFileSync(pre, JSON.stringify(meta), { mode: 0o600 });
	}
	console.log(live ? 'Completed Cedar House run' : 'Offline preflight complete', count);
}
main().catch((e) => {
	console.error(e);
	process.exitCode = 1;
});
