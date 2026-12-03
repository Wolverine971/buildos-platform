// apps/web/src/lib/components/ontology/linked-entities/linked-entities.service.test.ts
import { requireTestValue } from '$lib/test-helpers/require-test-value';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchLinkedEntities, linkEntities, unlinkEntity } from './linked-entities.service';

const emptyLinkedEntities = {
	tasks: [],
	plans: [],
	goals: [],
	milestones: [],
	documents: [],
	risks: [],
	events: [],
	requirements: []
};

const emptyAvailableEntities = {
	...emptyLinkedEntities
};

interface Deferred<T> {
	promise: Promise<T>;
	resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((resolvePromise) => {
		resolve = resolvePromise;
	});
	return { promise, resolve };
}

function linkedEntitiesResponse(): Response {
	return new Response(
		JSON.stringify({
			data: {
				linkedEntities: emptyLinkedEntities,
				availableEntities: emptyAvailableEntities
			}
		}),
		{ status: 200, headers: { 'Content-Type': 'application/json' } }
	);
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('fetchLinkedEntities', () => {
	it('deduplicates concurrent requests for the same entity and releases the request afterward', async () => {
		const requests: Deferred<Response>[] = [];
		const fetchMock = vi.fn(() => {
			const request = deferred<Response>();
			requests.push(request);
			return request.promise;
		});
		vi.stubGlobal('fetch', fetchMock);

		const first = fetchLinkedEntities('task-1', 'task', 'project-1');
		const second = fetchLinkedEntities('task-1', 'task', 'project-1');

		expect(fetchMock).toHaveBeenCalledTimes(1);
		requireTestValue(requests[0]).resolve(linkedEntitiesResponse());

		await expect(Promise.all([first, second])).resolves.toHaveLength(2);

		const third = fetchLinkedEntities('task-1', 'task', 'project-1');
		expect(fetchMock).toHaveBeenCalledTimes(2);
		requireTestValue(requests[1]).resolve(linkedEntitiesResponse());
		await third;
	});

	it('keeps a shared transport alive while another consumer still needs it', async () => {
		const request = deferred<Response>();
		let transportSignal: AbortSignal | undefined;
		const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
			transportSignal = init?.signal ?? undefined;
			return request.promise;
		});
		vi.stubGlobal('fetch', fetchMock);
		const firstController = new AbortController();
		const secondController = new AbortController();

		const first = fetchLinkedEntities('task-shared', 'task', 'project-shared', {
			signal: firstController.signal
		});
		const second = fetchLinkedEntities('task-shared', 'task', 'project-shared', {
			signal: secondController.signal
		});

		expect(fetchMock).toHaveBeenCalledTimes(1);
		firstController.abort();
		await expect(first).rejects.toMatchObject({ name: 'AbortError' });
		expect(transportSignal?.aborted).toBe(false);

		request.resolve(linkedEntitiesResponse());
		await expect(second).resolves.toMatchObject({ linkedEntities: emptyLinkedEntities });
	});

	it('aborts and retires a transport after its final consumer leaves', async () => {
		const requests: Array<Deferred<Response> & { signal?: AbortSignal }> = [];
		const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
			const request = deferred<Response>();
			requests.push({ ...request, signal: init?.signal ?? undefined });
			return request.promise;
		});
		vi.stubGlobal('fetch', fetchMock);
		const controller = new AbortController();

		const abandoned = fetchLinkedEntities('task-retired', 'task', 'project-retired', {
			signal: controller.signal
		});
		controller.abort();
		await expect(abandoned).rejects.toMatchObject({ name: 'AbortError' });
		expect(requireTestValue(requests[0]).signal?.aborted).toBe(true);

		// A new caller must not inherit the abandoned request, even if that transport ignores abort.
		const replacement = fetchLinkedEntities('task-retired', 'task', 'project-retired');
		expect(fetchMock).toHaveBeenCalledTimes(2);

		// The late abandoned request must not remove the newer request from the dedupe map.
		requireTestValue(requests[0]).resolve(linkedEntitiesResponse());
		await new Promise<void>((resolve) => setTimeout(resolve, 0));
		const sharedReplacement = fetchLinkedEntities('task-retired', 'task', 'project-retired');
		expect(fetchMock).toHaveBeenCalledTimes(2);

		requireTestValue(requests[1]).resolve(linkedEntitiesResponse());
		await expect(Promise.all([replacement, sharedReplacement])).resolves.toHaveLength(2);
	});
});

describe('parent links from the picker keep the parents it did not touch', () => {
	// The task's plan link uses the old "contains" name and it also sits in a milestone.
	const linkedForTask = {
		...emptyLinkedEntities,
		plans: [
			{
				id: 'plan-1',
				name: 'SEO outreach',
				edge_id: 'edge-plan',
				edge_rel: 'contains',
				edge_direction: 'incoming'
			}
		],
		milestones: [
			{
				id: 'ms-1',
				title: 'Soft launch',
				edge_id: 'edge-ms',
				edge_rel: 'has_task',
				edge_direction: 'incoming'
			}
		],
		goals: [
			{
				id: 'goal-old',
				name: 'Old goal',
				edge_id: 'edge-goal',
				edge_rel: 'supports_goal',
				edge_direction: 'outgoing'
			}
		]
	};

	function stubFetch() {
		const patches: Array<{ url: string; body: unknown }> = [];
		const deletes: string[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				if (init?.method === 'PATCH') {
					patches.push({ url, body: JSON.parse(String(init.body)) });
					return new Response(JSON.stringify({ data: {} }), { status: 200 });
				}
				if (init?.method === 'DELETE') {
					deletes.push(url);
					return new Response(JSON.stringify({ data: {} }), { status: 200 });
				}
				return new Response(
					JSON.stringify({
						data: { linkedEntities: linkedForTask, availableEntities: emptyAvailableEntities }
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } }
				);
			})
		);
		return { patches, deletes };
	}

	it('adding a goal sends the old-name plan, the supported goal and the milestone along', async () => {
		const { patches } = stubFetch();

		await linkEntities({
			sourceId: 'task-1',
			sourceKind: 'task',
			targetIds: ['goal-1'],
			targetKind: 'goal',
			projectId: 'project-1'
		});

		expect(patches).toHaveLength(1);
		expect(patches[0]?.url).toBe('/api/onto/tasks/task-1');
		expect(patches[0]?.body).toEqual({
			connections: [
				{ kind: 'plan', id: 'plan-1' },
				{ kind: 'goal', id: 'goal-old', rel: 'supports_goal' },
				{ kind: 'milestone', id: 'ms-1' },
				{ kind: 'goal', id: 'goal-1' }
			]
		});
	});

	it('removing a plan home saved under a retired name deletes that row directly', async () => {
		const { patches, deletes } = stubFetch();
		const plan = requireTestValue(linkedForTask.plans[0]);
		plan.edge_rel = 'has';

		await unlinkEntity({
			sourceId: 'task-1',
			sourceKind: 'task',
			linkedEntity: requireTestValue(linkedForTask.plans[0]) as never,
			linkedKind: 'plan',
			projectId: 'project-1'
		});

		plan.edge_rel = 'contains';
		expect(patches).toHaveLength(0);
		expect(deletes).toEqual(['/api/onto/edges/edge-plan']);
	});

	it('removing the milestone home keeps the plan and the supported goal', async () => {
		const { patches } = stubFetch();

		await unlinkEntity({
			sourceId: 'task-1',
			sourceKind: 'task',
			linkedEntity: requireTestValue(linkedForTask.milestones[0]) as never,
			linkedKind: 'milestone',
			projectId: 'project-1'
		});

		expect(patches[0]?.body).toEqual({
			connections: [
				{ kind: 'plan', id: 'plan-1' },
				{ kind: 'goal', id: 'goal-old', rel: 'supports_goal' }
			]
		});
	});

	it('removing a "contains" plan home keeps the milestone home and the supported goal', async () => {
		const { patches } = stubFetch();

		await unlinkEntity({
			sourceId: 'task-1',
			sourceKind: 'task',
			linkedEntity: requireTestValue(linkedForTask.plans[0]) as never,
			linkedKind: 'plan',
			projectId: 'project-1'
		});

		expect(patches[0]?.body).toEqual({
			connections: [
				{ kind: 'goal', id: 'goal-old', rel: 'supports_goal' },
				{ kind: 'milestone', id: 'ms-1' }
			]
		});
	});

	it('removing a supports_goal link is a single edge delete', async () => {
		const { patches, deletes } = stubFetch();

		await unlinkEntity({
			sourceId: 'task-1',
			sourceKind: 'task',
			linkedEntity: requireTestValue(linkedForTask.goals[0]) as never,
			linkedKind: 'goal',
			projectId: 'project-1'
		});

		expect(patches).toHaveLength(0);
		expect(deletes).toEqual(['/api/onto/edges/edge-goal']);
	});
});
