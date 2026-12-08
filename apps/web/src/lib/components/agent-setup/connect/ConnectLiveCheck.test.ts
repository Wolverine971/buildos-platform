// apps/web/src/lib/components/agent-setup/connect/ConnectLiveCheck.test.ts
// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConnectLiveCheck from './ConnectLiveCheck.svelte';

const NOW = Date.parse('2026-12-03T16:00:00Z');
const iso = (offset: number) => new Date(NOW + offset).toISOString();
const oauth = {
	id: 'codex',
	provider: 'remote_mcp',
	method: 'signin',
	created_at: iso(-86_400_000),
	last_used_at: null as string | null,
	client_name: 'Codex',
	name_verified: true,
	installation_name: 'Codex'
};
const key = { ...oauth, provider: 'codex-cli', method: 'key', installation_name: 'My laptop' };
type Caller = typeof oauth;

function serve(...lists: Array<Caller[] | 'signed-out'>) {
	const fetch = vi.fn(async () => {
		const callers = lists.length > 1 ? lists.shift() : lists[0];
		return callers === 'signed-out'
			? new Response('{}', { status: 401 })
			: Response.json({ data: { callers } });
	});
	vi.stubGlobal('fetch', fetch);
	return fetch;
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	vi.setSystemTime(NOW);
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

async function watch(method: 'signin' | 'key' = 'signin') {
	const view = render(ConnectLiveCheck, { appId: 'codex', method, since: NOW, active: true });
	await vi.advanceTimersByTimeAsync(0);
	return view;
}

describe('ConnectLiveCheck', () => {
	it('shows a self-named OAuth client as detected without confirming its identity', async () => {
		serve(
			[],
			[{ ...oauth, name_verified: false, created_at: iso(1000), last_used_at: iso(2000) }]
		);
		await watch();
		await vi.advanceTimersByTimeAsync(4000);
		expect(screen.getByText(/BuildOS sees "Codex". Ask Codex to list/)).toBeInTheDocument();
		expect(screen.queryByText('Codex is connected')).toBeNull();
	});
	it('ignores an agent that keeps working in the background', async () => {
		serve([{ ...oauth, last_used_at: iso(-60_000) }], [{ ...oauth, last_used_at: iso(2000) }]);
		await watch();
		await vi.advanceTimersByTimeAsync(4000);
		expect(screen.getByText('Waiting for Codex to check in…')).toBeInTheDocument();
	});

	it('distinguishes approval from the first authenticated MCP request', async () => {
		const approved = {
			...oauth,
			created_at: iso(0),
			client_name: 'Codex',
			installation_name: 'Codex (search only)'
		};
		serve([approved], [{ ...approved, last_used_at: iso(2000) }]);
		await watch();
		expect(
			screen.getByText(/BuildOS sees "Codex \(search only\)". Ask Codex to list/)
		).toBeInTheDocument();
		expect(screen.queryByText('Codex is connected')).toBeNull();
		await vi.advanceTimersByTimeAsync(4000);
		expect(screen.getByText('Codex is connected')).toBeInTheDocument();
	});

	it('waits for the selected key to be used, even when another connection checks in', async () => {
		const other = { ...oauth, created_at: iso(0), last_used_at: iso(1000) };
		serve(
			[],
			[
				key,
				other,
				{
					...key,
					id: 'other',
					provider: 'claude-code',
					created_at: iso(0),
					last_used_at: iso(1000)
				}
			],
			[{ ...key, last_used_at: iso(6000) }]
		);
		await watch('key');
		await vi.advanceTimersByTimeAsync(4000);
		expect(screen.queryByText('Codex is connected')).toBeNull();
		await vi.advanceTimersByTimeAsync(4000);
		expect(screen.getByText('Codex is connected')).toBeInTheDocument();
	});

	it('counts an old, idle connection that comes back to life', async () => {
		serve(
			[{ ...oauth, last_used_at: iso(-86_400_000) }],
			[{ ...oauth, last_used_at: iso(2000) }]
		);
		await watch();
		await vi.advanceTimersByTimeAsync(4000);
		expect(screen.getByText('Codex is connected')).toBeInTheDocument();
	});

	it('resumes after sign-in in another tab and detects a connection made during sign-in', async () => {
		serve('signed-out', [{ ...oauth, created_at: iso(1000), last_used_at: iso(5000) }]);
		await watch();
		expect(screen.getByText('Check it in Codex')).toBeInTheDocument();
		await vi.advanceTimersByTimeAsync(30_000);
		expect(screen.getByText('Codex is connected')).toBeInTheDocument();
	});

	it('stops polling after the guide closes during a status request', async () => {
		let finish!: (response: Response) => void;
		const fetch = vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					finish = resolve;
				})
		);
		vi.stubGlobal('fetch', fetch);
		const view = await watch();
		view.unmount();
		finish(Response.json({ data: { callers: [] } }));
		await vi.advanceTimersByTimeAsync(12_000);
		expect(fetch).toHaveBeenCalledTimes(1);
	});
});
