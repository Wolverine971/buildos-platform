// apps/web/src/routes/projects/[id]/page.server.test.ts
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { ensureActorIdMock, tryGetProjectFamilyMock } = vi.hoisted(() => ({
	ensureActorIdMock: vi.fn(),
	tryGetProjectFamilyMock: vi.fn()
}));

vi.mock('$lib/services/ontology/ontology-projects.service', () => ({
	ensureActorId: ensureActorIdMock
}));

vi.mock('$lib/services/ontology/project-hierarchy.service', () => ({
	tryGetProjectFamily: tryGetProjectFamilyMock
}));

import { load } from './+page.server';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';

type BundleAccess = {
	can_edit?: boolean;
	can_admin?: boolean;
	can_invite?: boolean;
	can_view_logs?: boolean;
	is_owner?: boolean;
	is_authenticated?: boolean;
	current_actor_id?: string | null;
};

type HarnessOptions = {
	userId?: string | null;
	bundleData?: Record<string, unknown> | null;
	bundleError?: { message: string; code?: string; details?: string } | null;
	fallbackData?: Record<string, unknown> | null;
	fallbackError?: { message: string; code?: string } | null;
	requestId?: string;
	access?: BundleAccess;
	pathname?: string;
	fullDataResponse?: Response;
	/** get_project_route_redirect's answer (null: not merged). */
	routeRedirect?: { data?: unknown; error?: unknown };
};

function buildDefaultAccess(userId: string | null | undefined): BundleAccess {
	return {
		can_edit: false,
		can_admin: false,
		can_invite: false,
		can_view_logs: false,
		is_owner: false,
		is_authenticated: Boolean(userId),
		current_actor_id: userId ? 'actor-current' : null
	};
}

function createHarness(options: HarnessOptions = {}) {
	const operations: string[] = [];
	const timingLabels: string[] = [];

	const userId = options.userId === undefined ? 'user-1' : options.userId;
	const accessDefaults = buildDefaultAccess(userId);
	const access = { ...accessDefaults, ...(options.access ?? {}) };

	const baseBundleData = {
		id: PROJECT_ID,
		name: 'Project 1',
		description: null,
		state_key: 'active',
		type_key: 'project',
		next_step_short: null,
		next_step_long: null,
		next_step_source: null,
		next_step_updated_at: null,
		icon_emoji: { glyphs: ['📖', '🔚'], source: 'llm', ranked: [['📖', 0.3]] },
		access
	};
	const bundleData = options.bundleData === undefined ? baseBundleData : options.bundleData;

	const from = vi.fn((table: string) => {
		operations.push(`from:${table}`);
		throw new Error(`Unexpected table requested: ${table}`);
	});

	const rpc = vi.fn((fn: string) => {
		if (fn === 'get_project_skeleton_with_access_v2') {
			operations.push(`rpc:${fn}`);
			return Promise.resolve({
				data: bundleData,
				error: options.bundleError ?? null
			});
		}
		if (fn === 'get_project_full') {
			operations.push(`rpc:${fn}`);
			return Promise.resolve({
				data: options.fallbackData ?? null,
				error: options.fallbackError ?? null
			});
		}
		if (fn === 'get_project_route_redirect') {
			return Promise.resolve({
				data: options.routeRedirect?.data ?? null,
				error: options.routeRedirect?.error ?? null
			});
		}
		throw new Error(`Unexpected RPC requested: ${fn}`);
	});

	const safeGetSession = vi
		.fn()
		.mockResolvedValue(
			userId ? { user: { id: userId, email: 'test@example.com' } } : { user: null }
		);
	const fetch = vi.fn(() => {
		operations.push('fetch:project-full-v2');
		return Promise.resolve(
			options.fullDataResponse ??
				Response.json({
					success: true,
					data: { project: { id: PROJECT_ID, name: 'Project 1' } }
				})
		);
	});

	const event = {
		params: { id: PROJECT_ID },
		route: { id: '/projects/[id]' },
		request: new Request(`https://buildos.test/projects/${PROJECT_ID}`, {
			headers: { 'x-vercel-id': options.requestId ?? 'iad1::project-request' }
		}),
		url: new URL(`https://buildos.test${options.pathname ?? `/projects/${PROJECT_ID}`}`),
		fetch,
		locals: {
			supabase: { rpc, from },
			safeGetSession,
			serverTiming: {
				measure: vi.fn(async (name: string, fn: () => Promise<unknown> | unknown) => {
					timingLabels.push(name);
					return await fn();
				})
			}
		}
	} as any;

	return {
		event,
		operations,
		timingLabels,
		from,
		rpc,
		safeGetSession,
		fetch
	};
}

describe('projects/[id] +page.server load (forwards to the project card)', () => {
	beforeEach(() => {
		ensureActorIdMock.mockReset();
		tryGetProjectFamilyMock.mockReset();
		vi.spyOn(console, 'error').mockImplementation(() => {});
	});

	afterEach(() => vi.restoreAllMocks());

	const card = (open: string, rest = '') => `/projects?open=${open}${rest}`;

	it('forwards a project you can open to its card on /projects', async () => {
		const { event, operations } = createHarness();

		await expect(load(event)).rejects.toMatchObject({
			status: 307,
			location: card(`project:${PROJECT_ID}`)
		});
		expect(operations).toEqual(['rpc:get_project_skeleton_with_access_v2']);
	});

	it('opens a linked task, doc or goal in the card reader and keeps other params', async () => {
		const taskId = '44444444-4444-4444-8444-444444444444';
		const { event } = createHarness({
			pathname: `/projects/${PROJECT_ID}?entity=task&entity_id=${taskId}&view=work`
		});

		await expect(load(event)).rejects.toMatchObject({
			status: 307,
			location: card(`task:${taskId}`, '&view=work')
		});
	});

	it('opens an old plan or milestone link in the card reader', async () => {
		const planId = '55555555-5555-4555-8555-555555555555';
		const { event } = createHarness({
			pathname: `/projects/${PROJECT_ID}?entity=plan&entity_id=${planId}&share=1`
		});

		await expect(load(event)).rejects.toMatchObject({
			status: 307,
			location: card(`plan:${planId}`, '&share=1')
		});
	});

	it('lets risk links ride along for the view to open', async () => {
		const riskId = '55555555-5555-4555-8555-555555555555';
		const { event } = createHarness({
			pathname: `/projects/${PROJECT_ID}?entity=risk&entity_id=${riskId}&share=1`
		});

		await expect(load(event)).rejects.toMatchObject({
			status: 307,
			location: card(`project:${PROJECT_ID}`, `&entity=risk&entity_id=${riskId}&share=1`)
		});
	});

	it('keeps the invite arrival hints for the card', async () => {
		const { event } = createHarness({
			pathname: `/projects/${PROJECT_ID}?joined=1&agentSetup=read`
		});

		await expect(load(event)).rejects.toMatchObject({
			location: card(`project:${PROJECT_ID}`, '&joined=1&agentSetup=read')
		});
	});

	it('sends logged-out visitors to sign in before any project read', async () => {
		const destination = `/projects/${PROJECT_ID}?view=docs`;
		const { event, operations, rpc } = createHarness({ userId: null, pathname: destination });

		await expect(load(event)).rejects.toMatchObject({
			status: 303,
			location: `/auth/login?redirect=${encodeURIComponent(destination)}`
		});
		expect(operations).toEqual([]);
		expect(rpc).not.toHaveBeenCalled();
	});

	it('forwards a combined project to its destination card before any access answer', async () => {
		const destination = '33333333-3333-4333-8333-333333333333';
		const { event } = createHarness({
			// People removed from the source before combining get "forbidden" here.
			bundleData: { route_access_state: 'forbidden' },
			pathname: `/projects/${PROJECT_ID}?view=work`,
			routeRedirect: { data: { status: 'merged', destination_project_id: destination } }
		});

		await expect(load(event)).rejects.toMatchObject({
			status: 307,
			location: card(`project:${destination}`, '&view=work')
		});
	});

	it('still forwards when the combine check or the access check fails', async () => {
		const forwarding = createHarness({
			routeRedirect: { error: { code: 'PGRST202', message: 'function not found' } }
		});
		await expect(load(forwarding.event)).rejects.toMatchObject({
			location: card(`project:${PROJECT_ID}`)
		});

		const access = createHarness({
			bundleError: { code: 'UND_ERR_SOCKET', message: 'fetch failed' }
		});
		await expect(load(access.event)).rejects.toMatchObject({
			location: card(`project:${PROJECT_ID}`)
		});
	});

	it('answers not found with a 404', async () => {
		const { event } = createHarness({ bundleData: null });
		await expect(load(event)).rejects.toMatchObject({ status: 404 });
	});

	it('answers a signed-in nonmember with the 403 screen instead of forwarding', async () => {
		const { event } = createHarness({ bundleData: { route_access_state: 'forbidden' } });

		await expect(load(event)).rejects.toMatchObject({
			status: 403,
			body: { message: 'You do not have access to this project.' }
		});
	});

	it('sends a Workspace link home to /projects', async () => {
		const { event } = createHarness({
			bundleData: { id: PROJECT_ID, kind: 'workspace', route_access_state: 'allowed' }
		});

		await expect(load(event)).rejects.toMatchObject({ status: 307, location: '/projects' });
	});

	it('opens ?doc= deep links in the card reader before any read', async () => {
		const documentId = '22222222-2222-4222-8222-222222222222';
		const { event, operations } = createHarness({
			pathname: `/projects/${PROJECT_ID}?doc=${documentId}&openPublish=true`
		});

		await expect(load(event)).rejects.toMatchObject({
			status: 307,
			location: `/projects?open=document:${documentId}`
		});
		expect(operations).toEqual([]);
	});

	it('drops a malformed ?doc= value and opens the project card', async () => {
		const { event } = createHarness({ pathname: `/projects/${PROJECT_ID}?doc=not-a-uuid` });

		await expect(load(event)).rejects.toMatchObject({
			status: 307,
			location: card(`project:${PROJECT_ID}`)
		});
	});

	it('rejects invalid project ids before any read', async () => {
		const { event, operations } = createHarness();
		event.params.id = 'project-1';

		await expect(load(event)).rejects.toMatchObject({ status: 400 });
		expect(operations).toEqual([]);
	});
});
