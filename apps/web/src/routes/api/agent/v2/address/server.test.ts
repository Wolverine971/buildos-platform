// apps/web/src/routes/api/agent/v2/address/server.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WhereItSits } from '@buildos/shared-agent-ops/ontology/where-it-sits';

const mocks = vi.hoisted(() => ({ resolveWhereItSits: vi.fn() }));
vi.mock('@buildos/shared-agent-ops/ontology/where-it-sits', () => ({
	resolveWhereItSits: mocks.resolveWhereItSits
}));
// A read that throws is reported; the report is not under test here.
vi.mock('$lib/utils/api-response', async (importOriginal) => {
	const original = await importOriginal<typeof import('$lib/utils/api-response')>();
	class QuietApiResponse extends original.ApiResponse {
		static override internalError(_error: unknown, message?: string) {
			return original.ApiResponse.error(message ?? 'Internal server error', 500);
		}
	}
	return { ...original, ApiResponse: QuietApiResponse };
});

import { GET } from './+server';

const USER_ID = 'd1000000-0000-4000-8000-000000000001';
const TASK_ID = 'A1000000-0000-4000-8000-00000000000A';
const PROJECT_ID = 'b2000000-0000-4000-8000-000000000002';
const ENTRY_ID = 'e5000000-0000-4000-8000-000000000005';

/** The person's own client: only the two "what kind is it" reads go through it here. */
function client(kinds: Record<string, string | null> = {}) {
	const reads: { table: string; id: string }[] = [];
	return {
		reads,
		from(table: string) {
			return {
				select: () => ({
					eq: (_column: string, id: string) => ({
						maybeSingle: async () => {
							reads.push({ table, id });
							const kind = kinds[table];
							return { data: kind ? { kind } : null, error: null };
						}
					})
				})
			};
		}
	};
}

function event(query: string, options: { signedIn?: boolean; supabase?: unknown } = {}) {
	const { signedIn = true, supabase = client() } = options;
	return {
		url: new URL(`http://localhost/api/agent/v2/address${query}`),
		locals: {
			supabase,
			safeGetSession: async () => ({ user: signedIn ? { id: USER_ID } : null })
		}
	} as never;
}

function found(place: WhereItSits) {
	mocks.resolveWhereItSits.mockResolvedValue(new Map([[place.id, place]]));
}

const HOME = { id: PROJECT_ID, name: 'The Cadre', parent: null };

describe('GET /api/agent/v2/address', () => {
	beforeEach(() => {
		mocks.resolveWhereItSits.mockReset();
		mocks.resolveWhereItSits.mockResolvedValue(new Map());
	});

	it('refuses a signed-out request without looking anything up', async () => {
		const response = await GET(event(`?id=${TASK_ID}`, { signedIn: false }));
		expect(response.status).toBe(401);
		expect(response.headers.get('cache-control')).toBe('private, no-store');
		expect(mocks.resolveWhereItSits).not.toHaveBeenCalled();
	});

	it('refuses an id that is not a UUID, and a kind it does not know', async () => {
		expect((await GET(event('?id=task-1'))).status).toBe(400);
		expect((await GET(event(''))).status).toBe(400);
		expect((await GET(event(`?id=${TASK_ID}&kind=folder`))).status).toBe(400);
		expect(mocks.resolveWhereItSits).not.toHaveBeenCalled();
	});

	it('answers 404 for an id that is unknown or not readable by this person', async () => {
		const response = await GET(event(`?id=${TASK_ID}`));
		expect(response.status).toBe(404);
		const body = await response.json();
		expect(body.success).toBe(false);
		expect(body.data).toBeUndefined();
	});

	it('answers a task id with where it sits and a project-focus launch', async () => {
		const id = TASK_ID.toLowerCase();
		const place: WhereItSits = {
			kind: 'task',
			id,
			title: 'Call Ana',
			homeProject: HOME,
			chain: [{ kind: 'project', id: PROJECT_ID, title: 'The Cadre' }]
		};
		found(place);
		const supabase = client();

		const response = await GET(event(`?id=${TASK_ID}&kind=task`, { supabase }));

		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('private, no-store');
		// The lookup runs on the person's own client, with the id and kind that were asked for.
		expect(mocks.resolveWhereItSits).toHaveBeenCalledWith(supabase, [
			{ id: TASK_ID, kind: 'task' }
		]);
		expect((await response.json()).data).toEqual({
			place,
			launch: {
				contextType: 'global',
				initialProjectFocus: {
					focusType: 'task',
					focusEntityId: id,
					focusEntityName: 'Call Ana',
					projectId: PROJECT_ID,
					projectName: 'The Cadre'
				}
			}
		});
		// A task needs nothing more than the lookup.
		expect(supabase.reads).toEqual([]);
	});

	it('opens the Everything chat for the Workspace project', async () => {
		found({
			kind: 'project',
			id: PROJECT_ID,
			title: 'Workspace',
			homeProject: HOME,
			chain: []
		});
		const supabase = client({ onto_projects: 'workspace' });

		const response = await GET(event(`?id=${PROJECT_ID}`, { supabase }));

		expect((await response.json()).data.launch).toEqual({ contextType: 'global' });
		expect(supabase.reads).toEqual([{ table: 'onto_projects', id: PROJECT_ID }]);
	});

	it('names the person or organization a knowledge entry is', async () => {
		found({
			kind: 'knowledge_entry',
			id: ENTRY_ID,
			title: 'Acme',
			homeProject: null,
			chain: []
		});

		const response = await GET(
			event(`?id=${ENTRY_ID}&kind=knowledge_entry`, {
				supabase: client({ knowledge_entities: 'org' })
			})
		);

		expect((await response.json()).data.launch).toEqual({
			contextType: 'global',
			initialKnowledgeFocus: { entity_id: ENTRY_ID, name: 'Acme', kind: 'org' }
		});
	});

	it('answers 404 when a knowledge entry has a type the chat does not know', async () => {
		found({
			kind: 'knowledge_entry',
			id: ENTRY_ID,
			title: 'Acme',
			homeProject: null,
			chain: []
		});
		const response = await GET(
			event(`?id=${ENTRY_ID}`, { supabase: client({ knowledge_entities: 'toString' }) })
		);
		expect(response.status).toBe(404);
	});

	it('answers 500, not a launch, when the lookup itself fails', async () => {
		mocks.resolveWhereItSits.mockRejectedValue(new Error('Could not read onto_tasks'));
		const response = await GET(event(`?id=${TASK_ID}`));
		expect(response.status).toBe(500);
		expect((await response.json()).success).toBe(false);
	});
});
