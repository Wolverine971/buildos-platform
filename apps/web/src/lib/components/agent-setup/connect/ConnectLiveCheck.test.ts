// apps/web/src/lib/components/agent-setup/connect/ConnectLiveCheck.test.ts
// @vitest-environment jsdom
// The "Did it work?" step must not cheer for an agent that was already busy, and must cheer
// for the connection the person just made.
import { cleanup, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConnectLiveCheck from './ConnectLiveCheck.svelte';

const NOW = Date.parse('2026-12-03T16:00:00Z');
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
type Caller = { id: string; status: string; last_used_at: string | null; metadata?: object };

let responses: Caller[][] = [];
function serve(...lists: Caller[][]) {
	responses = lists;
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => {
			const callers = responses.length > 1 ? responses.shift()! : responses[0]!;
			return new Response(JSON.stringify({ success: true, data: { callers } }), {
				status: 200
			});
		})
	);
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
	render(ConnectLiveCheck, { appName: 'Codex', method, since: NOW, active: true });
	await vi.advanceTimersByTimeAsync(0);
}

describe('ConnectLiveCheck', () => {
	it('ignores an agent that keeps working in the background', async () => {
		const busy = { id: 'busy', status: 'trusted', last_used_at: iso(60_000) };
		serve([busy], [busy], [{ ...busy, last_used_at: iso(-5_000) }]);
		await watch();
		await vi.advanceTimersByTimeAsync(9_000);
		expect(screen.getByText('Waiting for Codex to check in…')).toBeInTheDocument();
	});

	it('turns green when a new connection appears', async () => {
		const busy = { id: 'busy', status: 'trusted', last_used_at: iso(60_000) };
		const fresh = {
			id: 'new',
			status: 'trusted',
			last_used_at: null,
			metadata: { installation_name: 'Codex' }
		};
		serve([busy], [busy], [busy, fresh]);
		await watch();
		await vi.advanceTimersByTimeAsync(9_000);
		expect(screen.getByText('Codex is connected')).toBeInTheDocument();
	});

	it('waits for a new key to be used before calling it connected', async () => {
		const key = { id: 'key', status: 'trusted', last_used_at: null };
		serve([], [key], [{ ...key, last_used_at: iso(-1_000) }]);
		await watch('key');
		await vi.advanceTimersByTimeAsync(1);
		expect(screen.queryByText('Codex is connected')).toBeNull();
		await vi.advanceTimersByTimeAsync(9_000);
		expect(screen.getByText('Codex is connected')).toBeInTheDocument();
	});

	it('counts an old, idle connection that comes back to life', async () => {
		const idle = { id: 'idle', status: 'trusted', last_used_at: iso(30 * 86_400_000) };
		serve([idle], [idle], [{ ...idle, last_used_at: iso(-2_000) }]);
		await watch();
		await vi.advanceTimersByTimeAsync(9_000);
		expect(screen.getByText('Codex is connected')).toBeInTheDocument();
	});

	it('offers a check to run in the app when nobody is signed in', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('{}', { status: 401 }))
		);
		await watch();
		expect(await screen.findByText('Check it in Codex')).toBeInTheDocument();
	});
});
