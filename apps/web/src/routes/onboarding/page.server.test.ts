// apps/web/src/routes/onboarding/page.server.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
const { ensureActor, projects, workspaceItems } = vi.hoisted(() => ({
	ensureActor: vi.fn(),
	projects: vi.fn(),
	workspaceItems: vi.fn()
}));
vi.mock('$lib/server/workspace-guard', () => ({ workspaceHasLiveItems: workspaceItems }));
vi.mock('$lib/services/ontology/ontology-projects.service', () => ({
	ensureActorId: ensureActor,
	fetchProjectSummaries: projects
}));
import { load } from './+page.server';
import { load as register } from '../register/+page.server';
import { load as signup } from '../signup/+page.server';

describe('onboarding entry and resume', () => {
	beforeEach(() => {
		ensureActor.mockReset().mockResolvedValue('actor');
		projects.mockReset().mockResolvedValue([]);
		workspaceItems.mockReset().mockResolvedValue(false);
	});
	const loadSetup = async (user: Record<string, unknown>) =>
		(await load({
			locals: {
				supabase: {},
				safeGetSession: async () => ({ user: { id: 'user-1', ...user } })
			},
			depends: vi.fn(),
			url: new URL('https://example.test/onboarding')
		} as any)) as { savedStep: number; savedProjectId: string | null };
	const resume = async (user: Record<string, unknown>) => (await loadSetup(user)).savedStep;
	const project = { id: 'project-1', name: 'Launch', kind: 'project', state_key: 'active' };
	const sharedId = '11111111-1111-4111-8111-111111111111';
	const sharedProject = {
		id: sharedId,
		name: 'Spring Launch',
		kind: 'project',
		state_key: 'active',
		owner_actor_id: 'owner-actor',
		access_role: 'editor'
	};
	/** Answers the owner-name lookup and the member's AI access. */
	const joinedSupabase = (agentAccess: string) => {
		const chain = (data: unknown): any => {
			const c: any = {
				select: () => c,
				eq: () => c,
				is: () => c,
				maybeSingle: async () => ({ data })
			};
			return c;
		};
		return {
			from: vi.fn((table: string) =>
				table === 'onto_actors'
					? chain({ name: 'DJ Wayne' })
					: chain({ agent_access: agentAccess })
			)
		};
	};

	it('opens a new account on the project box, before any questions', async () => {
		expect(await resume({ onboarding_step: 0 })).toBe(0);
	});
	it('sends an account that answered the questions but never made a project back to the box', async () => {
		expect(
			await resume({
				onboarding_step: 1,
				onboarding_intent: 'organize',
				onboarding_stakes: 'high'
			})
		).toBe(0);
		expect(workspaceItems).toHaveBeenCalledWith({}, 'actor');
	});
	it('asks the two questions once a first project exists', async () => {
		projects.mockResolvedValue([project]);
		expect(await resume({ onboarding_step: 1 })).toBe(1);
		expect(workspaceItems).not.toHaveBeenCalled();
	});
	it('counts a note saved to the Workspace as a start', async () => {
		workspaceItems.mockResolvedValue(true);
		expect(await resume({ onboarding_step: 1 })).toBe(1);
	});
	it('moves past the questions once they are answered', async () => {
		projects.mockResolvedValue([project]);
		expect(
			await loadSetup({
				onboarding_step: 1,
				onboarding_intent: 'plan',
				onboarding_stakes: 'low'
			})
		).toMatchObject({ savedStep: 2, savedProjectId: project.id });
	});
	it('keeps an explorer’s skipped project optional on resume', async () => {
		projects.mockResolvedValue([project]);
		expect(
			await loadSetup({ onboarding_intent: 'explore', onboarding_stakes: 'low' })
		).toMatchObject({ savedStep: 2, savedProjectId: null });
	});
	it('returns to project review when several fit and the user never selected one', async () => {
		projects.mockResolvedValue([project, { ...project, id: 'project-2' }]);
		expect(
			await loadSetup({ onboarding_intent: 'plan', onboarding_stakes: 'high' })
		).toMatchObject({ savedStep: 0, savedProjectId: null });
	});
	it('preserves a Workspace start when a project was added later', async () => {
		projects.mockResolvedValue([project]);
		workspaceItems.mockResolvedValue(true);
		expect(
			await loadSetup({
				onboarding_step: 3,
				onboarding_intent: 'plan',
				onboarding_stakes: 'low'
			})
		).toMatchObject({ savedStep: 3, savedProjectId: null });
	});
	it('restores server milestones and preserves an OAuth return without duplicate profile queries', async () => {
		const supabase = { from: vi.fn() };
		const result = await load({
			locals: {
				supabase,
				safeGetSession: async () => ({
					user: {
						id: 'user-1',
						onboarding_step: 3,
						onboarding_project_id: 'project-1',
						onboarding_intent: 'organize',
						onboarding_stakes: 'high'
					}
				})
			},
			depends: vi.fn(),
			url: new URL('https://example.test/onboarding?calendar=1')
		} as any);
		expect(result).toMatchObject({
			savedStep: 3,
			savedProjectId: 'project-1',
			savedIntent: 'organize',
			calendarReturn: true
		});
		expect(supabase.from).not.toHaveBeenCalled();
	});
	it("opens the joined-project start for someone who only joined another person's project", async () => {
		const joined = {
			id: sharedId,
			name: 'Spring Launch',
			kind: 'project',
			state_key: 'active',
			owner_actor_id: 'owner-actor',
			access_role: 'editor'
		};
		projects.mockResolvedValue([joined]);
		const supabase = joinedSupabase('write');
		const result = (await load({
			locals: {
				supabase,
				safeGetSession: async () => ({ user: { id: 'user-1', onboarding_step: 0 } })
			},
			depends: vi.fn(),
			url: new URL(`https://example.test/onboarding?joined=${sharedId}`)
		} as any)) as Record<string, unknown>;
		expect(result.joinedProject).toEqual({
			id: sharedId,
			name: 'Spring Launch',
			role: 'editor',
			ownerName: 'DJ Wayne',
			agentAccess: 'on'
		});
		// A joined project is never mistaken for their own first project.
		expect(result.existingProjects).toEqual([]);
		expect(result.savedProjectId).toBeNull();
		expect(result.savedStep).toBe(0);
	});
	it('sends someone who already started their own setup to the project they joined', async () => {
		projects.mockResolvedValue([sharedProject]);
		await expect(
			load({
				locals: {
					supabase: joinedSupabase('off'),
					safeGetSession: async () => ({
						user: {
							id: 'user-1',
							onboarding_step: 2,
							onboarding_intent: 'explore',
							onboarding_stakes: 'low'
						}
					})
				},
				depends: vi.fn(),
				url: new URL(`https://example.test/onboarding?joined=${sharedId}`)
			} as any)
		).rejects.toMatchObject({ status: 303, location: `/projects/${sharedId}?joined=1` });
	});
	it('opens the joined project for someone who already finished setup', async () => {
		await expect(
			load({
				locals: {
					safeGetSession: async () => ({
						user: { id: 'user-1', onboarding_completed_at: '2026-09-09' }
					})
				},
				depends: vi.fn(),
				url: new URL(`https://example.test/onboarding?joined=${sharedId}`)
			} as any)
		).rejects.toMatchObject({ status: 303, location: `/projects/${sharedId}?joined=1` });
	});
	it('keeps projects they own out of the joined start', async () => {
		projects.mockResolvedValue([{ ...project, owner_actor_id: 'actor' }]);
		const result = (await loadSetup({ onboarding_step: 1 })) as Record<string, unknown>;
		expect(result.joinedProject).toBeNull();
		expect(result.savedProjectId).toBe('project-1');
	});
	it('routes an already completed session to Today before loading projects', async () => {
		await expect(
			load({
				locals: {
					safeGetSession: async () => ({
						user: { id: 'user-1', onboarding_completed_at: '2026-09-09' }
					})
				},
				depends: vi.fn(),
				url: new URL('https://example.test/onboarding')
			} as any)
		).rejects.toMatchObject({ status: 303, location: '/projects' });
		expect(ensureActor).not.toHaveBeenCalled();
	});
	it.each([
		{ alias: register, status: 301 },
		{ alias: signup, status: 308 }
	])(
		'preserves invitation and attribution parameters on registration aliases',
		async ({ alias, status }) => {
			const url = new URL(
				'https://example.test/register?redirect=%2Finvites%2Fabc&utm_source=invite'
			);
			await expect(alias({ url } as any)).rejects.toMatchObject({
				status,
				location: '/auth/register?redirect=%2Finvites%2Fabc&utm_source=invite'
			});
		}
	);
});
