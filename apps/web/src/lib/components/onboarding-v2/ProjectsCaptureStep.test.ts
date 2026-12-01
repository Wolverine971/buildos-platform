// apps/web/src/lib/components/onboarding-v2/ProjectsCaptureStep.test.ts
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import ProjectsCaptureStep from './ProjectsCaptureStep.svelte';
import { readOnboardingDraft, writeOnboardingDraft } from '$lib/utils/onboarding-state';
import { FIRST_PROJECT_EXAMPLES } from '$lib/constants/first-project-examples';

const { check } = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock('$lib/components/agent/project-creation-recovery', () => ({ checkProjectCreation: check }));
vi.mock('$lib/components/agent/AgentChatModal.svelte', async () => ({
	default: (await import('./ProjectCreationChat.test-harness.svelte')).default
}));
vi.mock('$lib/services/calendar-analysis-notification.bridge', () => ({
	startCalendarAnalysis: vi.fn()
}));
vi.mock('$lib/services/loop-telemetry', () => ({ trackLoopEvent: vi.fn() }));
vi.mock('$lib/services/posthog', () => ({ captureEvent: vi.fn() }));
// jsdom has no Web Animations API; transitions are unrelated to this handoff contract.
vi.mock('svelte/transition', () => ({
	fade: () => ({ duration: 0 }),
	scale: () => ({ duration: 0 })
}));

const packet = {
	project: {
		id: 'saved-project',
		name: 'A saved project',
		description: 'A useful first structure.',
		next_step_short: 'Write the brief'
	},
	start_here: null,
	counts: { goals: 1, tasks: 2, documents: 0, plans: 0, milestones: 0 },
	sample_entities: []
};

describe('onboarding project creation handoff', () => {
	beforeEach(() => {
		localStorage.clear();
		vi.clearAllMocks();
		check.mockResolvedValue({ status: 'review' });
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url) =>
				Response.json(
					String(url).includes('activation-packet')
						? { success: true, data: packet }
						: { connected: false }
				)
			)
		);
	});

	it('preserves the original session after minimize and resumes without resending the draft', async () => {
		render(ProjectsCaptureStep, {
			userId: 'user',
			onNext: vi.fn(),
			onProjectsCreated: vi.fn()
		});
		await fireEvent.input(screen.getByRole('textbox'), { target: { value: 'Launch my idea' } });
		await fireEvent.click(screen.getByRole('button', { name: 'Shape my first project' }));
		await screen.findByText('Auto send: true');
		await fireEvent.click(screen.getByRole('button', { name: 'Minimize setup' }));
		await screen.findByText(/No saved project was found yet/);
		expect(screen.getByRole('textbox')).toHaveValue('Launch my idea');
		expect(screen.getByRole('button', { name: 'Shape my first project' })).toBeDisabled();
		expect(readOnboardingDraft('user', 'capture')).toMatchObject({
			creationSessionId: 'creation-session',
			submittedSource: 'Launch my idea'
		});
		await fireEvent.click(screen.getByRole('button', { name: 'Resume setup chat' }));
		await screen.findByText('Session: creation-session');
		expect(screen.getByText('Auto send: false')).toBeInTheDocument();
		expect(screen.getByText('Draft: none')).toBeInTheDocument();
	});

	it('recovers the project after reload and reopens its original conversation', async () => {
		writeOnboardingDraft('user', 'capture', {
			draft: 'Launch my idea',
			submittedSource: 'Launch my idea',
			creationSessionId: 'creation-session'
		});
		const conversation = { projectId: 'saved-project', sessionId: 'creation-session' };
		check.mockResolvedValue({ status: 'saved', projectIds: ['saved-project'], conversation });
		const onProjectsCreated = vi.fn();
		const props = {
			userId: 'user',
			savedProjectId: 'saved-project',
			onNext: vi.fn(),
			onProjectsCreated
		};
		const view = render(ProjectsCaptureStep, props);
		await screen.findByText('A saved project');
		await waitFor(() =>
			expect(onProjectsCreated).toHaveBeenCalledWith(
				['saved-project'],
				expect.objectContaining({ tasks: 2, goals: 1 })
			)
		);
		expect(readOnboardingDraft('user', 'capture')).toMatchObject({
			phase: 'receipt',
			creationSessionId: null,
			conversation,
			draft: '',
			source: 'Launch my idea'
		});
		view.unmount();
		render(ProjectsCaptureStep, props);
		await fireEvent.click(await screen.findByRole('button', { name: 'Continue conversation' }));
		await screen.findByText('Session: creation-session');
		expect(screen.getByText('Auto send: false')).toBeInTheDocument();
		expect(screen.getByText('Draft: none')).toBeInTheDocument();
	});

	it('opens a fresh project chat for a different project being reviewed', async () => {
		writeOnboardingDraft('user', 'capture', {
			projectIds: ['earlier-project'],
			conversation: { projectId: 'earlier-project', sessionId: 'earlier-session' }
		});
		render(ProjectsCaptureStep, {
			userId: 'user',
			savedProjectId: 'saved-project',
			onNext: vi.fn(),
			onProjectsCreated: vi.fn()
		});
		await fireEvent.click(await screen.findByRole('button', { name: 'Adjust in chat' }));
		await screen.findByText('Session: new');
		expect(screen.getByText('Auto send: false')).toBeInTheDocument();
	});

	it('loads a whole example into an empty box and steps aside once the person types', async () => {
		render(ProjectsCaptureStep, {
			userId: 'user',
			onNext: vi.fn(),
			onProjectsCreated: vi.fn()
		});
		const example = FIRST_PROJECT_EXAMPLES[0]!;
		await fireEvent.click(screen.getByRole('button', { name: example.label }));
		expect(screen.getByRole('textbox')).toHaveValue(example.text);
		expect(screen.getByRole('button', { name: 'Try it with this example' })).toBeEnabled();
		expect(screen.getByText(/This is a made-up example/)).toBeInTheDocument();

		await fireEvent.input(screen.getByRole('textbox'), {
			target: { value: `${example.text} Also the box is glass.` }
		});
		expect(screen.queryByRole('button', { name: example.label })).toBeNull();
		expect(screen.getByRole('button', { name: 'Shape my first project' })).toBeEnabled();
	});

	it('leaves by the skip path when one is given', async () => {
		const onNext = vi.fn();
		const onSkip = vi.fn();
		render(ProjectsCaptureStep, {
			userId: 'user',
			isSkippable: true,
			onNext,
			onSkip,
			onProjectsCreated: vi.fn()
		});
		await fireEvent.click(screen.getByRole('button', { name: 'Skip for now and look around' }));
		await waitFor(() => expect(onSkip).toHaveBeenCalledTimes(1));
		expect(onNext).not.toHaveBeenCalled();
	});
});

describe('first project receipt: brief email and calendar', () => {
	const tasks = [
		{ kind: 'task', id: 't1', name: 'Settle pricing' },
		{ kind: 'task', id: 't2', name: 'Write the landing page' },
		{ kind: 'goal', id: 'g1', name: 'Launch in March' }
	];
	let requests: Array<{ url: string; method: string; body: Record<string, unknown> | null }>;

	function recovered(source: string) {
		writeOnboardingDraft('user', 'capture', {
			draft: source,
			submittedSource: source,
			creationSessionId: 'creation-session'
		});
		check.mockResolvedValue({ status: 'saved', projectIds: ['saved-project'] });
		render(ProjectsCaptureStep, {
			userId: 'user',
			userEmail: 'sam@example.test',
			onNext: vi.fn(),
			onProjectsCreated: vi.fn()
		});
	}

	beforeEach(() => {
		localStorage.clear();
		vi.clearAllMocks();
		requests = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url, init?: RequestInit) => {
				const body = init?.body ? JSON.parse(String(init.body)) : null;
				requests.push({ url: String(url), method: init?.method ?? 'GET', body });
				if (String(url).includes('activation-packet'))
					return Response.json({
						success: true,
						data: { ...packet, sample_entities: tasks }
					});
				if (String(url) === '/api/onboarding')
					return Response.json({
						success: true,
						data: {
							brief: {
								emailOn: true,
								turnedOn: true,
								timeOfDay: '08:00:00',
								timezone: 'UTC'
							}
						}
					});
				if (String(url) === '/api/notification-preferences')
					return Response.json({ success: true, data: { preference: {} } });
				return Response.json({ connected: false });
			})
		);
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('turns the brief email on, shows what it will say, and lets them switch it off', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-25T15:00:00Z') });
		recovered('Launch my idea');

		await screen.findByText('Your first brief arrives tomorrow at 8:00 AM');
		expect(requests.find((request) => request.url === '/api/onboarding')?.body).toMatchObject({
			action: 'enable_first_brief'
		});
		expect(screen.getByText(/to sam@example\.test/)).toBeInTheDocument();
		const preview = screen.getByLabelText('Preview of your first brief');
		expect(preview).toHaveTextContent('A saved project');
		expect(preview).toHaveTextContent('Start here: Write the brief');
		expect(preview).toHaveTextContent('Settle pricing');
		expect(preview).not.toHaveTextContent('Launch in March');

		await fireEvent.click(screen.getByRole('button', { name: 'Turn the email off' }));
		await screen.findByText(/The brief email is off/);
		expect(
			requests.find((request) => request.url === '/api/notification-preferences')
		).toMatchObject({ method: 'PUT', body: { should_email_daily_brief: false } });
	});

	it('promises a same-day brief only when the morning is still ahead', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-25T05:30:00Z') });
		recovered('Launch my idea');
		await screen.findByText('Your first brief arrives today at 8:00 AM');
	});

	it('asks for the calendar in terms of the tasks it would place', async () => {
		recovered('Launch my idea');
		const calendar = await screen.findByLabelText('Calendar connection');
		// The packet counts 2 tasks.
		await waitFor(() => expect(calendar).toHaveTextContent('Put these 2 tasks on your week'));
		expect(screen.getByRole('button', { name: 'Connect Google Calendar' })).toBeEnabled();
	});

	it('does not start a brief for a project made from an untouched example', async () => {
		recovered(FIRST_PROJECT_EXAMPLES[0]!.text);
		await screen.findByText(/This came from the example/);
		await screen.findByLabelText('Calendar connection');
		expect(requests.some((request) => request.url === '/api/onboarding')).toBe(false);
		expect(screen.queryByLabelText('Morning brief email')).toBeNull();

		await fireEvent.click(screen.getByRole('button', { name: 'Start my own project' }));
		expect(screen.getByRole('textbox')).toHaveValue('');
		expect(screen.getByText('Nothing ready? See it work on an example:')).toBeInTheDocument();
	});
});
