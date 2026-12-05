// apps/web/src/routes/api/onboarding/server.test.ts
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { RequestEvent } from './$types';

const {
	saveIntentAndStakesMock,
	completeOnboardingV3Mock,
	ensureActorIdMock,
	saveProgressMock,
	workspaceHasLiveItemsMock,
	memberAccessMock
} = vi.hoisted(() => ({
	memberAccessMock: vi.fn(),
	saveIntentAndStakesMock: vi.fn(),
	completeOnboardingV3Mock: vi.fn(),
	ensureActorIdMock: vi.fn(),
	saveProgressMock: vi.fn(),
	workspaceHasLiveItemsMock: vi.fn()
}));

vi.mock('$lib/server/ontology-project-access', () => ({
	requireProjectMemberAccess: memberAccessMock
}));
vi.mock('$lib/server/onboarding-progress', () => ({ saveOnboardingProgress: saveProgressMock }));
vi.mock('$lib/server/workspace-guard', () => ({
	workspaceHasLiveItems: workspaceHasLiveItemsMock
}));

vi.mock('$lib/server/onboarding.service', () => ({
	OnboardingServerService: vi.fn().mockImplementation(function () {
		return {
			saveIntentAndStakes: saveIntentAndStakesMock,
			completeOnboardingV3: completeOnboardingV3Mock,
			saveUserInputs: vi.fn(),
			saveUserInputOnly: vi.fn(),
			getUserContextSummary: vi.fn(),
			completeOnboarding: vi.fn()
		};
	})
}));

vi.mock('$lib/services/ontology/ontology-projects.service', () => ({
	ensureActorId: ensureActorIdMock
}));

import { POST } from './+server';

// The complete_v3 gate head-counts onto_project_members (real projects only) for the
// user's actor.
const createSupabaseMock = (workspaceProjectCount: number) => {
	const chain: any = {
		select: vi.fn(() => chain),
		eq: vi.fn(() => chain),
		is: vi.fn(() => Promise.resolve({ count: workspaceProjectCount, error: null }))
	};
	return { from: vi.fn(() => chain), chain };
};

const createEvent = (
	body: Record<string, unknown>,
	{ withUser = true, workspaceProjectCount = 0 } = {}
): RequestEvent => {
	return {
		request: {
			json: vi.fn().mockResolvedValue(body)
		},
		locals: {
			supabase: createSupabaseMock(workspaceProjectCount),
			safeGetSession: vi.fn().mockResolvedValue({
				user: withUser ? { id: 'user-1' } : null
			})
		}
	} as unknown as RequestEvent;
};

const completeV3Body = (overrides: Record<string, unknown> = {}) => ({
	action: 'complete_v3',
	onboardingData: {
		intent: 'unstuck',
		stakes: 'medium',
		projectsCreated: 1,
		tasksCreated: 4,
		goalsCreated: 2,
		smsEnabled: false,
		emailEnabled: true,
		timeSpentSeconds: 187,
		...overrides
	}
});

describe('POST /api/onboarding', () => {
	beforeEach(() => {
		saveIntentAndStakesMock.mockReset();
		completeOnboardingV3Mock.mockReset();
		ensureActorIdMock.mockReset();
		ensureActorIdMock.mockResolvedValue('actor-1');
		saveProgressMock.mockReset();
		workspaceHasLiveItemsMock.mockReset();
		workspaceHasLiveItemsMock.mockResolvedValue(false);
	});

	describe('complete_joined (finished the "You\'re in <project>" start)', () => {
		const projectId = '11111111-1111-4111-8111-111111111111';
		const joinedEvent = (
			body: Record<string, unknown>,
			{ joined = true, completed = false } = {}
		): RequestEvent => {
			const chain: any = {
				select: vi.fn(() => chain),
				eq: vi.fn(() => chain),
				neq: vi.fn(() => chain),
				is: vi.fn(() => chain),
				maybeSingle: vi.fn(async () => ({ data: joined ? { id: projectId } : null, error: null }))
			};
			return {
				request: { json: vi.fn().mockResolvedValue(body) },
				locals: {
					supabase: { from: vi.fn(() => chain), chain },
					safeGetSession: vi.fn().mockResolvedValue({
						user: { id: 'user-1', onboarding_completed_at: completed ? '2026-12-05' : null }
					})
				}
			} as unknown as RequestEvent;
		};
		beforeEach(() => memberAccessMock.mockReset().mockResolvedValue({ ok: true }));

		it('rejects a bad project id without touching setup', async () => {
			const response = await POST(joinedEvent({ action: 'complete_joined', projectId: 'x' }));
			expect(response.status).toBe(400);
			expect(completeOnboardingV3Mock).not.toHaveBeenCalled();
		});
		it('refuses a project they are not in', async () => {
			memberAccessMock.mockResolvedValue({
				ok: false,
				response: new Response(null, { status: 403 })
			});
			const response = await POST(joinedEvent({ action: 'complete_joined', projectId }));
			expect(response.status).toBe(403);
			expect(completeOnboardingV3Mock).not.toHaveBeenCalled();
		});
		it('refuses their own project or Workspace', async () => {
			const event = joinedEvent({ action: 'complete_joined', projectId }, { joined: false });
			const response = await POST(event);
			expect(response.status).toBe(400);
			expect((event.locals.supabase as any).chain.neq).toHaveBeenCalledWith(
				'created_by',
				'actor-1'
			);
			expect(completeOnboardingV3Mock).not.toHaveBeenCalled();
		});
		it('finishes setup without the two questions for a member', async () => {
			const response = await POST(
				joinedEvent({ action: 'complete_joined', projectId, door: 'ai' })
			);
			expect(response.status).toBe(200);
			expect(memberAccessMock).toHaveBeenCalledWith(
				expect.objectContaining({ projectId, user: expect.objectContaining({ id: 'user-1' }) })
			);
			expect(completeOnboardingV3Mock).toHaveBeenCalledWith(
				'user-1',
				expect.objectContaining({ intent: null, stakes: null })
			);
		});
		it('does nothing the second time', async () => {
			const response = await POST(
				joinedEvent({ action: 'complete_joined', projectId }, { completed: true })
			);
			expect(response.status).toBe(200);
			expect(completeOnboardingV3Mock).not.toHaveBeenCalled();
		});
	});

	it('rejects unauthenticated requests', async () => {
		const response = await POST(
			createEvent({ action: 'save_intent_stakes' }, { withUser: false })
		);
		expect(response.status).toBe(401);
	});
	it.each([0, 5, 1.5, '2'])('rejects invalid saved milestone %s', async (step) => {
		const response = await POST(createEvent({ action: 'save_progress', step }));
		expect(response.status).toBe(400);
		expect(saveProgressMock).not.toHaveBeenCalled();
	});
	it('validates project identifiers and uses only the authenticated user for progress', async () => {
		const invalid = await POST(
			createEvent({ action: 'save_progress', step: 2, projectId: 'bad-id' })
		);
		expect(invalid.status).toBe(400);
		const event = createEvent({
			action: 'save_progress',
			step: 2,
			projectId: null,
			userId: 'someone-else'
		});
		expect((await POST(event)).status).toBe(200);
		expect(saveProgressMock).toHaveBeenCalledWith(event.locals, 'user-1', 2, null);
	});

	it('validates complete_v3 payload shape', async () => {
		const response = await POST(
			createEvent(completeV3Body({ intent: 'organize', stakes: 'high', projectsCreated: -1 }))
		);

		const payload = await response.json();
		expect(response.status).toBe(400);
		expect(payload.error).toContain('projectsCreated');
		expect(completeOnboardingV3Mock).not.toHaveBeenCalled();
	});

	it('accepts valid complete_v3 payload', async () => {
		const response = await POST(createEvent(completeV3Body(), { workspaceProjectCount: 1 }));

		expect(response.status).toBe(200);
		expect(completeOnboardingV3Mock).toHaveBeenCalledWith('user-1', {
			intent: 'unstuck',
			stakes: 'medium',
			projectsCreated: 1,
			tasksCreated: 4,
			goalsCreated: 2,
			smsEnabled: false,
			emailEnabled: true,
			timeSpentSeconds: 187
		});
	});

	it('rejects non-explore completion when the workspace has zero projects', async () => {
		const response = await POST(
			createEvent(completeV3Body({ projectsCreated: 0, tasksCreated: 0, goalsCreated: 0 }), {
				workspaceProjectCount: 0
			})
		);

		const payload = await response.json();
		expect(response.status).toBe(400);
		expect(payload.error).toContain('first project');
		expect(completeOnboardingV3Mock).not.toHaveBeenCalled();
	});

	it('rejects non-explore completion even when the client claims projects were created', async () => {
		// The gate trusts the workspace count, not the client payload.
		const response = await POST(
			createEvent(completeV3Body({ projectsCreated: 5 }), { workspaceProjectCount: 0 })
		);

		expect(response.status).toBe(400);
		expect(completeOnboardingV3Mock).not.toHaveBeenCalled();
	});

	it('allows explore completion with zero projects (explicit empty-workspace branch)', async () => {
		const response = await POST(
			createEvent(
				completeV3Body({
					intent: 'explore',
					projectsCreated: 0,
					tasksCreated: 0,
					goalsCreated: 0
				}),
				{ workspaceProjectCount: 0 }
			)
		);

		expect(response.status).toBe(200);
		expect(completeOnboardingV3Mock).toHaveBeenCalled();
	});

	it('allows non-explore completion with zero created-this-session when the workspace already has projects', async () => {
		const response = await POST(
			createEvent(completeV3Body({ projectsCreated: 0, tasksCreated: 0, goalsCreated: 0 }), {
				workspaceProjectCount: 3
			})
		);

		expect(response.status).toBe(200);
		expect(completeOnboardingV3Mock).toHaveBeenCalled();
	});

	it('counts only real projects, never the Workspace', async () => {
		const event = createEvent(completeV3Body(), { workspaceProjectCount: 1 });
		await POST(event);
		const { chain } = event.locals.supabase as any;
		expect(chain.select).toHaveBeenCalledWith('id, onto_projects!inner(kind)', {
			count: 'exact',
			head: true
		});
		expect(chain.eq).toHaveBeenCalledWith('onto_projects.kind', 'project');
		expect(workspaceHasLiveItemsMock).not.toHaveBeenCalled();
	});

	it('lets a non-explorer finish with loose items in the Workspace instead of a project', async () => {
		workspaceHasLiveItemsMock.mockResolvedValue(true);
		const event = createEvent(
			completeV3Body({ projectsCreated: 0, tasksCreated: 0, goalsCreated: 0 }),
			{ workspaceProjectCount: 0 }
		);
		const response = await POST(event);

		expect(response.status).toBe(200);
		expect(workspaceHasLiveItemsMock).toHaveBeenCalledWith(event.locals.supabase, 'actor-1');
		expect(completeOnboardingV3Mock).toHaveBeenCalled();
	});
});
