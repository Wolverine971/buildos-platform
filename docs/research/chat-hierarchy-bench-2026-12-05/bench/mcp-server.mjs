// docs/research/chat-hierarchy-bench-2026-12-05/bench/mcp-server.mjs
// A tiny tool server (MCP over stdio, no dependencies) that serves one arm's tools over the
// made-up world, and logs every call so the bench can count hops and bytes read.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { buildWorld } from './world.mjs';
import { armTools } from './arms.mjs';

const ARM = process.env.BENCH_ARM ?? 'today';
const LOG = process.env.BENCH_LOG ?? null;
const world = buildWorld();
const tools = armTools(ARM, world); // [{ name, description, inputSchema, run(args) }]
const byName = new Map(tools.map((t) => [t.name, t]));

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
	if (!line.trim()) return;
	let req;
	try {
		req = JSON.parse(line);
	} catch {
		return;
	}
	const { id, method, params } = req;
	if (method === 'initialize') {
		return send({
			jsonrpc: '2.0',
			id,
			result: {
				protocolVersion: params?.protocolVersion ?? '2025-06-18',
				capabilities: { tools: {} },
				serverInfo: { name: 'buildos', version: '0.0.1' }
			}
		});
	}
	if (method === 'tools/list') {
		return send({
			jsonrpc: '2.0',
			id,
			result: {
				tools: tools.map(({ name, description, inputSchema }) => ({
					name,
					description,
					inputSchema
				}))
			}
		});
	}
	if (method === 'tools/call') {
		const tool = byName.get(params?.name);
		let text;
		let isError = false;
		try {
			if (!tool) throw new Error(`Unknown tool: ${params?.name}`);
			const out = tool.run(params?.arguments ?? {});
			text = typeof out === 'string' ? out : JSON.stringify(out);
		} catch (error) {
			isError = true;
			text = JSON.stringify({
				error: error instanceof Error ? error.message : String(error)
			});
		}
		if (LOG)
			appendFileSync(
				LOG,
				JSON.stringify({
					tool: params?.name,
					args: params?.arguments ?? {},
					chars: text.length,
					isError
				}) + '\n'
			);
		return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError } });
	}
	if (id !== undefined) send({ jsonrpc: '2.0', id, result: {} });
});
