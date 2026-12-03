// packages/shared-agent-ops/src/ontology/doc-tree-plan.store.test.ts
//
// The connector between the plan engine and the database. What would be noticed if it broke:
// archived documents treated as movable, a lost save race reported as a crash instead of
// retried, or the wrong rows sent to the one-transaction save.
import { describe, expect, it, vi } from 'vitest';
import { applyDocTreePlan } from './doc-tree-plan.apply';
import {
	DOC_TREE_PLAN_APPLY_RPC,
	DocTreeProjectUnavailableError,
	DocTreeSaveRejectedError,
	DocTreeWriteAccessError,
	createSupabaseDocTreePlanStore
} from './doc-tree-plan.store';
import { outline } from './doc-tree-plan.test-helpers';

const PROJECT = 'project-1';

type Row = {
	id: string;
	title: string;
	state_key: string;
	deleted_at: string | null;
	archived_at: string | null;
};
const row = (id: string, extra: Partial<Row> = {}): Row => ({
	id,
	title: `Fresh title of ${id}`,
	state_key: 'ready',
	deleted_at: null,
	archived_at: null,
	...extra
});

function fakeClient(options: {
	structure?: unknown;
	sharedFolder?: string | null;
	rows?: Row[];
	rpcErrors?: Array<string | { message: string; code?: string } | null>;
	projectMissing?: boolean;
}) {
	let version = (options.structure as { version: number } | undefined)?.version ?? 1;
	let structure = options.structure ?? { version: 1, root: [] };
	const rpc = vi.fn(async (_name: string, args: Record<string, any>) => {
		const next = (options.rpcErrors ?? []).shift() ?? null;
		if (next) return { data: null, error: typeof next === 'string' ? { message: next } : next };
		structure = args.p_next_structure;
		version = args.p_next_structure.version;
		return { data: { structure }, error: null };
	});
	const from = vi.fn((table: string) => {
		const builder: Record<string, any> = {};
		for (const method of ['select', 'eq', 'is']) builder[method] = vi.fn(() => builder);
		builder.maybeSingle = vi.fn(async () => ({
			data: options.projectMissing
				? null
				: {
						doc_structure: structure,
						shared_folder_document_id: options.sharedFolder ?? null
					},
			error: null
		}));
		if (table === 'onto_documents') {
			builder.then = (resolve: (value: unknown) => unknown) =>
				resolve({ data: options.rows ?? [], error: null });
		}
		return builder;
	});
	return { client: { from, rpc } as never, rpc, from, version: () => version };
}

const tree = () => ({
	version: 5,
	root: outline(`
		shared
		marketing
		  emails
		  old-archived
		gear
		guide
	`)
});
const rows = () => [
	row('shared'),
	row('marketing'),
	row('emails'),
	row('old-archived', { state_key: 'archived' }),
	row('gear'),
	row('guide'),
	row('deleted-doc', { deleted_at: '2026-01-01T00:00:00Z' })
];

describe('createSupabaseDocTreePlanStore', () => {
	it('loads the tree, treats archived and deleted documents as not movable, and pins the shared folder', async () => {
		const { client } = fakeClient({ structure: tree(), sharedFolder: 'shared', rows: rows() });
		const snapshot = await createSupabaseDocTreePlanStore(client).load(PROJECT);

		expect(snapshot.version).toBe(5);
		expect([...snapshot.liveDocumentIds].sort()).toEqual([
			'emails',
			'gear',
			'guide',
			'marketing',
			'shared'
		]);
		expect([...snapshot.pinnedDocumentIds]).toEqual(['shared']);
		expect(snapshot.sharedFolderId).toBe('shared');
		expect(snapshot.titles?.get('gear')).toBe('Fresh title of gear');
	});

	it('does not pin a shared folder that has been archived', async () => {
		const { client } = fakeClient({
			structure: tree(),
			sharedFolder: 'shared',
			rows: rows().map((r) =>
				r.id === 'shared' ? { ...r, archived_at: '2026-01-01T00:00:00Z' } : r
			)
		});
		const snapshot = await createSupabaseDocTreePlanStore(client).load(PROJECT);
		expect(snapshot.sharedFolderId).toBeNull();
		expect(snapshot.pinnedDocumentIds.size).toBe(0);
	});

	it('says the project is unavailable when the caller cannot read it', async () => {
		const { client } = fakeClient({ projectMissing: true });
		await expect(createSupabaseDocTreePlanStore(client).load(PROJECT)).rejects.toBeInstanceOf(
			DocTreeProjectUnavailableError
		);
	});

	it('sends folders, the next tree and only the changed child lists to the one-transaction save', async () => {
		const { client, rpc } = fakeClient({
			structure: tree(),
			sharedFolder: 'shared',
			rows: rows()
		});
		const outcome = await applyDocTreePlan(createSupabaseDocTreePlanStore(client), {
			projectId: PROJECT,
			actorId: 'actor-1',
			folderId: (ref) => `new-${ref}`,
			plan: {
				folders: [{ ref: 'how', title: 'How we do things', top_level: true }],
				placements: [
					{ document_id: 'gear', parent_ref: 'how' },
					{ document_id: 'guide', parent_ref: 'how' }
				]
			}
		});

		expect(outcome.status).toBe('applied');
		expect(rpc).toHaveBeenCalledTimes(1);
		const [name, args] = rpc.mock.calls[0] as [string, Record<string, any>];
		expect(name).toBe(DOC_TREE_PLAN_APPLY_RPC);
		expect(args.p_project_id).toBe(PROJECT);
		expect(args.p_expected_version).toBe(5);
		expect(args.p_next_structure.version).toBe(6);
		expect(args.p_create_folders).toEqual([
			{ id: 'new-how', title: 'How we do things', description: '' }
		]);
		expect(args.p_remove_folder_ids).toEqual([]);
		expect(args.p_changed_by).toBe('actor-1');
		// Only the new folder's child list changed; Marketing's did not.
		expect(args.p_children_updates).toEqual([
			{
				document_id: 'new-how',
				children: [
					{ id: 'gear', order: 0 },
					{ id: 'guide', order: 1 }
				]
			}
		]);
		// The hidden archived entry is still in the tree that gets saved.
		expect(JSON.stringify(args.p_next_structure)).toContain('old-archived');
	});

	it('turns a lost save race into a retry on a fresh read', async () => {
		const { client, rpc } = fakeClient({
			structure: tree(),
			rows: rows(),
			rpcErrors: ['doc_structure_version_conflict']
		});
		const outcome = await applyDocTreePlan(createSupabaseDocTreePlanStore(client), {
			projectId: PROJECT,
			folderId: (ref) => `new-${ref}`,
			plan: { placements: [{ document_id: 'gear', parent_id: 'marketing' }] }
		});
		expect(outcome.status).toBe('applied');
		expect(outcome.status === 'applied' && outcome.attempts).toBe(2);
		expect(rpc).toHaveBeenCalledTimes(2);
	});

	it('reports missing edit access as such, and any other database error as a failure', async () => {
		const denied = fakeClient({
			structure: tree(),
			rows: rows(),
			rpcErrors: ['doc_structure_access_denied']
		});
		const plan = { placements: [{ document_id: 'gear', parent_id: 'marketing' }] };
		await expect(
			applyDocTreePlan(createSupabaseDocTreePlanStore(denied.client), {
				projectId: PROJECT,
				folderId: (ref) => ref,
				plan
			})
		).rejects.toBeInstanceOf(DocTreeWriteAccessError);

		const broken = fakeClient({
			structure: tree(),
			rows: rows(),
			rpcErrors: ['connection reset']
		});
		await expect(
			applyDocTreePlan(createSupabaseDocTreePlanStore(broken.client), {
				projectId: PROJECT,
				folderId: (ref) => ref,
				plan
			})
		).rejects.toThrow('Failed to save the document tree: connection reset');
	});

	it('tells a save the database refused (nothing changed) apart from one with no answer', async () => {
		const refused = fakeClient({
			structure: tree(),
			rows: rows(),
			rpcErrors: [{ message: 'doc_tree_plan_folder_not_removable', code: 'P0001' }]
		});
		const plan = { placements: [{ document_id: 'gear', parent_id: 'marketing' }] };
		await expect(
			applyDocTreePlan(createSupabaseDocTreePlanStore(refused.client), {
				projectId: PROJECT,
				folderId: (ref) => ref,
				plan
			})
		).rejects.toBeInstanceOf(DocTreeSaveRejectedError);

		const lost = fakeClient({
			structure: tree(),
			rows: rows(),
			rpcErrors: [{ message: 'TypeError: fetch failed', code: '' }]
		});
		const failed = applyDocTreePlan(createSupabaseDocTreePlanStore(lost.client), {
			projectId: PROJECT,
			folderId: (ref) => ref,
			plan
		});
		await expect(failed).rejects.not.toBeInstanceOf(DocTreeSaveRejectedError);
		await expect(failed).rejects.toThrow('fetch failed');
	});

	it('knows the titles of archived documents, so a card can name what went missing', async () => {
		const { client } = fakeClient({ structure: tree(), rows: rows() });
		const snapshot = await createSupabaseDocTreePlanStore(client).load(PROJECT);
		expect(snapshot.titles?.get('old-archived')).toBe('Fresh title of old-archived');
		expect(snapshot.liveDocumentIds.has('old-archived')).toBe(false);
	});

	it('undo sends the folders to remove', async () => {
		const { client, rpc } = fakeClient({ structure: tree(), rows: rows() });
		const store = createSupabaseDocTreePlanStore(client);
		const applied = await applyDocTreePlan(store, {
			projectId: PROJECT,
			folderId: (ref) => `new-${ref}`,
			plan: {
				folders: [{ ref: 'how', title: 'How we do things', top_level: true }],
				placements: [{ document_id: 'gear', parent_ref: 'how' }]
			}
		});
		if (applied.status !== 'applied') throw new Error('expected applied');
		// The new folder row exists now.
		const after = fakeClient({
			structure: (rpc.mock.calls[0] as [string, Record<string, any>])[1].p_next_structure,
			rows: [...rows(), row('new-how')]
		});
		const undone = await applyDocTreePlan(createSupabaseDocTreePlanStore(after.client), {
			projectId: PROJECT,
			folderId: (ref) => `new-${ref}`,
			plan: applied.inverse
		});
		expect(undone.status).toBe('applied');
		expect(
			(after.rpc.mock.calls[0] as [string, Record<string, any>])[1].p_remove_folder_ids
		).toEqual(['new-how']);
	});
});
