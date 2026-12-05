// apps/web/src/lib/components/agent-setup/connect/ConnectProblemForm.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ConnectProblemForm from './ConnectProblemForm.svelte';
import { connectProblemReport } from './connect-problem';

const apps = [
	{ value: 'chatgpt', label: 'ChatGPT' },
	{ value: 'codex', label: 'Codex' }
];
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('File a problem', () => {
	it('sends a bug report naming the app, the step and the page', async () => {
		const fetchMock = vi.fn(async () => new Response('{"success":true}', { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);
		render(ConnectProblemForm, { apps, app: 'chatgpt' });
		await fireEvent.click(screen.getByRole('button', { name: 'File a problem' }));
		expect((screen.getByLabelText('Which app?') as HTMLSelectElement).value).toBe('chatgpt');
		await fireEvent.change(screen.getByLabelText('Where did it go wrong?'), {
			target: { value: 'project' }
		});
		await fireEvent.input(screen.getByLabelText('What happened?'), {
			target: { value: 'Connected, but it cannot find Spring Launch.' }
		});
		await fireEvent.input(screen.getByLabelText(/Your email/), {
			target: { value: 'sam@example.com' }
		});
		await fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
		expect(await screen.findByText('Got it, thank you')).toBeInTheDocument();
		const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
		expect(body.category).toBe('bug');
		expect(body.user_email).toBe('sam@example.com');
		expect(body.feedback_text).toContain('App: ChatGPT');
		expect(body.feedback_text).toContain('Where: Connected, but it can’t see my project');
		expect(body.feedback_text).toContain('cannot find Spring Launch');
	});

	it('asks for more before sending a one-word report', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		render(ConnectProblemForm, { apps, open: true });
		await fireEvent.input(screen.getByLabelText('What happened?'), { target: { value: 'broken' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
		expect(screen.getByRole('alert')).toHaveTextContent('at least a sentence');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('keeps what they wrote when sending fails', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('{"error":"Too many reports. Try again later."}', { status: 429 }))
		);
		render(ConnectProblemForm, { apps, open: true });
		await fireEvent.input(screen.getByLabelText('What happened?'), {
			target: { value: 'The approval page never opened.' }
		});
		await fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
		expect(await screen.findByRole('alert')).toHaveTextContent('Too many reports');
		expect((screen.getByLabelText('What happened?') as HTMLTextAreaElement).value).toBe(
			'The approval page never opened.'
		);
	});
});

describe('connectProblemReport', () => {
	it('stays inside the feedback limit', () => {
		const text = connectProblemReport({
			app: 'Codex',
			step: 'Something else',
			details: 'x'.repeat(9000),
			page: '/integrations/codex',
			browser: 'y'.repeat(900)
		});
		expect(text.length).toBe(5000);
		expect(text.startsWith('Agent connection problem\nApp: Codex')).toBe(true);
	});
});
