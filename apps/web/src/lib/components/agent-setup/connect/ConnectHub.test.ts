// apps/web/src/lib/components/agent-setup/connect/ConnectHub.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ConnectHub from './ConnectHub.svelte';
import { CONNECT_APPS } from './connect-guides';

vi.mock('$app/navigation', () => ({ replaceState: vi.fn() }));
afterEach(() => {
	cleanup();
	window.location.hash = '';
});

describe('ConnectHub', () => {
	it('shows every app with its own tile and starts on ChatGPT sign-in', () => {
		render(ConnectHub);
		expect(CONNECT_APPS.map((app) => app.name)).toEqual([
			'ChatGPT',
			'Claude',
			'Claude Code',
			'Codex',
			'Gemini',
			'Other apps'
		]);
		for (const app of CONNECT_APPS)
			expect(
				screen.getByRole('button', { name: app.name + ' ' + app.where })
			).toBeInTheDocument();
		expect(screen.getByRole('heading', { name: 'Connect ChatGPT' })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: /Show me where to click/ })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Copy BuildOS address' })).toBeInTheDocument();
	});

	it('explains that ChatGPT takes no key and offers the apps that do', async () => {
		render(ConnectHub);
		await fireEvent.click(screen.getByRole('button', { name: 'Use a key' }));
		expect(screen.getByText("ChatGPT doesn't take keys")).toBeInTheDocument();
		await fireEvent.click(screen.getByRole('button', { name: 'Codex', exact: true }));
		expect(screen.getByRole('heading', { name: 'Connect Codex' })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Copy config.toml' })).toBeInTheDocument();
		expect(screen.getByRole('link', { name: /Generate a key/ })).toHaveAttribute(
			'href',
			'https://build-os.com/profile?tab=people#agents'
		);
	});

	it('opens on the app and method named in the link and keeps project context for the guide', async () => {
		window.location.hash =
			'app=claude-code&method=key&project=10000000-0000-4000-8000-000000000001';
		render(ConnectHub);
		expect(
			await screen.findByRole('heading', { name: 'Connect Claude Code' })
		).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Use a key' })).toHaveAttribute(
			'aria-pressed',
			'true'
		);
		expect(screen.getByRole('link', { name: /Detailed Claude Code guide/ })).toHaveAttribute(
			'href',
			'/integrations/claude-code#project=10000000-0000-4000-8000-000000000001'
		);
	});
});
