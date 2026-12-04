// apps/web/src/routes/projects/[id]/project-route-redirects.test.ts
import { describe, expect, it, vi } from 'vitest';

const consolidation = vi.hoisted(() => ({ root: '' }));
vi.mock('$lib/supabase/admin', () => ({ createAdminSupabaseClient: () => ({}) }));
vi.mock('$lib/server/consolidation/consolidation.service', () => ({
	ConsolidationError: class extends Error {},
	loadConsolidationView: async () => ({ run: { root_project_id: consolidation.root } })
}));

import { load as loadClassicProject } from './old/+page.server';
import { load as loadProjectsOld } from '../../projects-old/[id]/+page.server';
import { load as loadWorkspace } from '../../workspace/+page.server';
import { load as loadDocumentPage } from './documents/[document_id]/+page.server';
import { load as loadTaskPage } from './tasks/[task_id]/+page.server';
import { load as loadOrganize } from './organize/+page.server';
import { load as loadConsolidate } from './consolidate/[run_id]/+page.server';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';

describe('legacy project route redirects', () => {
	it('keeps the open project when entering through /workspace', async () => {
		const search = `?open=project:${PROJECT_ID}`;
		await expect(
			Promise.resolve().then(() =>
				loadWorkspace({ url: new URL(`https://buildos.test/workspace${search}`) } as never)
			)
		).rejects.toMatchObject({ status: 307, location: `/projects${search}` });
	});

	it.each([
		['/projects/[id]/old', loadClassicProject, `/projects/${PROJECT_ID}/old`],
		['/projects-old/[id]', loadProjectsOld, `/projects-old/${PROJECT_ID}`]
	])(
		'%s preserves the query while redirecting to the canonical V2 route',
		async (_, load, path) => {
			await expect(
				Promise.resolve().then(() =>
					load({
						params: { id: PROJECT_ID },
						url: new URL(`https://buildos.test${path}?from=bookmark`)
					} as never)
				)
			).rejects.toMatchObject({
				status: 307,
				location: `/projects/${PROJECT_ID}?from=bookmark`
			});
		}
	);
});

const ITEM_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_ID = '33333333-3333-4333-8333-333333333333';

function event(
	path: string,
	params: Record<string, string>,
	opts: { user?: boolean; merged?: string } = {}
) {
	return {
		params,
		url: new URL(`https://buildos.test${path}`),
		locals: {
			safeGetSession: vi
				.fn()
				.mockResolvedValue({ user: opts.user === false ? null : { id: 'user-1' } }),
			supabase: {
				rpc: vi.fn().mockResolvedValue({
					data: opts.merged
						? { status: 'merged', destination_project_id: opts.merged }
						: null,
					error: null
				})
			}
		}
	} as never;
}

async function location(load: (event: never) => unknown, e: never) {
	try {
		await load(e);
	} catch (thrown) {
		return thrown as { status: number; location?: string };
	}
	throw new Error('expected a redirect');
}

describe('pages under a project forward into its card on /projects', () => {
	it('opens a doc or task from its old page in the card reader', async () => {
		const doc = await location(
			loadDocumentPage as never,
			event(`/projects/${PROJECT_ID}/documents/${ITEM_ID}`, {
				id: PROJECT_ID,
				document_id: ITEM_ID
			})
		);
		expect(doc).toMatchObject({ status: 307, location: `/projects?open=document:${ITEM_ID}` });

		const task = await location(
			loadTaskPage as never,
			event(`/projects/${PROJECT_ID}/tasks/${ITEM_ID}`, { id: PROJECT_ID, task_id: ITEM_ID })
		);
		expect(task).toMatchObject({ status: 307, location: `/projects?open=task:${ITEM_ID}` });
	});

	it('sends logged-out visitors to sign in first', async () => {
		const path = `/projects/${PROJECT_ID}/tasks/${ITEM_ID}`;
		const result = await location(
			loadTaskPage as never,
			event(path, { id: PROJECT_ID, task_id: ITEM_ID }, { user: false })
		);
		expect(result).toMatchObject({
			status: 303,
			location: `/auth/login?redirect=${encodeURIComponent(path)}`
		});
	});

	it('opens Organize inside the card with its second project, item and history', async () => {
		const result = await location(
			loadOrganize as never,
			event(
				`/projects/${PROJECT_ID}/organize?with=${OTHER_ID}&document=${ITEM_ID}&history=1`,
				{
					id: PROJECT_ID
				}
			)
		);
		expect(result).toMatchObject({
			status: 307,
			location: `/projects?open=project:${PROJECT_ID}&tool=organize&with=${OTHER_ID}&ref=document:${ITEM_ID}&history=1`
		});
	});

	it('organizes a combined project in its destination', async () => {
		const result = await location(
			loadOrganize as never,
			event(`/projects/${PROJECT_ID}/organize`, { id: PROJECT_ID }, { merged: OTHER_ID })
		);
		expect(result.location).toBe(`/projects?open=project:${OTHER_ID}&tool=organize`);
	});

	it("opens a consolidation run (the chat's review link) in its own project's card", async () => {
		// The run belongs to another project (this one was combined into it, say).
		consolidation.root = OTHER_ID;
		const result = await location(
			loadConsolidate as never,
			event(`/projects/${PROJECT_ID}/consolidate/${ITEM_ID}`, {
				id: PROJECT_ID,
				run_id: ITEM_ID
			})
		);
		expect(result).toMatchObject({
			status: 307,
			location: `/projects?open=project:${OTHER_ID}&tool=consolidate&run=${ITEM_ID}`
		});
	});
});
