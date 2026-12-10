// apps/web/src/lib/components/onboarding-v3/StartDoors.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import StartDoors from './StartDoors.svelte';

vi.mock('$app/navigation', () => ({ replaceState: vi.fn() }));
vi.mock('$lib/services/posthog', () => ({ captureEvent: vi.fn() }));

const joined = { id: 'p1', name: 'Spring Launch', role: 'editor' as const, ownerName: 'DJ Wayne' };

beforeEach(() => {
	window.scrollTo = vi.fn() as never;
	// The connection check asks who is connected; nobody yet.
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response(JSON.stringify({ data: { callers: [] } }), { status: 200 }))
	);
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	window.location.hash = '';
});

describe('StartDoors', () => {
	it('offers a new account the two doors and a skip', async () => {
		const onFinish = vi.fn();
		render(StartDoors, { onFinish });
		expect(
			screen.getByRole('heading', { name: 'How do you want to start?' })
		).toBeInTheDocument();
		expect(screen.getByRole('button', { name: /Have my AI set it up/ })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: /Show me how it works/ })).toBeInTheDocument();
		await fireEvent.click(
			screen.getByRole('button', { name: /Skip, I’ll describe my project/ })
		);
		expect(onFinish).toHaveBeenCalledWith(null);
	});

	it('walks the tour and ends on starting a first project', async () => {
		const onFinish = vi.fn();
		render(StartDoors, { onFinish });
		await fireEvent.click(screen.getByRole('button', { name: /Show me how it works/ }));
		for (let i = 0; i < 3; i++)
			await fireEvent.click(screen.getByRole('button', { name: /Next/ }));
		expect(
			screen.getByRole('heading', { name: 'Your AI can work in it too' })
		).toBeInTheDocument();
		await fireEvent.click(screen.getByRole('button', { name: /Start my first project/ }));
		expect(onFinish).toHaveBeenCalledWith('learn');
	});

	it('aims both doors at the project someone joined', async () => {
		const onFinish = vi.fn();
		render(StartDoors, { joined, onFinish });
		expect(
			screen.getByRole('heading', { name: 'You’re in Spring Launch' })
		).toBeInTheDocument();
		expect(screen.getByText('DJ Wayne’s project. You’re an editor.')).toBeInTheDocument();
		await fireEvent.click(screen.getByRole('button', { name: /Have my AI catch me up/ }));
		expect(screen.getByRole('heading', { name: 'Connect your AI' })).toBeInTheDocument();
		expect(
			screen.getByText(/Use BuildOS to open the “Spring Launch” project/)
		).toBeInTheDocument();
		expect(screen.getByText(/Spring Launch is already ticked/)).toBeInTheDocument();
		// The approval screen will pre-tick this project.
		expect(JSON.parse(localStorage.getItem('buildos:connect-project-hint')!).projectId).toBe(
			'p1'
		);
		expect(await screen.findByText(/Waiting for ChatGPT to connect/)).toBeInTheDocument();
		await fireEvent.click(screen.getByRole('button', { name: /Open Spring Launch/ }));
		expect(onFinish).toHaveBeenCalledWith('ai');
	});

	it('stays green after going Back and opening the AI door again', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				const checkedIn = new Date().toISOString();
				return Response.json({
					data: {
						callers: [
							{
								id: 'c1',
								provider: 'chatgpt',
								method: 'signin',
								client_name: 'ChatGPT',
								name_verified: true,
								installation_name: 'ChatGPT',
								created_at: checkedIn,
								last_used_at: checkedIn
							}
						]
					}
				});
			})
		);
		render(StartDoors, { onFinish: vi.fn() });
		await fireEvent.click(screen.getByRole('button', { name: /Have my AI set it up/ }));
		expect(await screen.findByText(/Your AI is connected/)).toBeInTheDocument();
		await fireEvent.click(screen.getByRole('button', { name: /^Back$/ }));
		await fireEvent.click(screen.getByRole('button', { name: /Have my AI set it up/ }));
		expect(screen.getByText(/Your AI is connected/)).toBeInTheDocument();
		expect(screen.getByRole('button', { name: /Continue/ })).toBeInTheDocument();
	});

	it('offers only the tour when the owner keeps AI out of the project', () => {
		render(StartDoors, {
			joined: { ...joined, agentAccess: 'off' as const },
			onFinish: vi.fn()
		});
		expect(screen.queryByRole('button', { name: /Have my AI catch me up/ })).toBeNull();
		expect(screen.getByRole('button', { name: /Show me around/ })).toBeInTheDocument();
	});
});
