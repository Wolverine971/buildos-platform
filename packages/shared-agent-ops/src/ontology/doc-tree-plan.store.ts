// packages/shared-agent-ops/src/ontology/doc-tree-plan.store.ts
//
// The database half of a document-tree plan (doc-tree-plan.apply.ts decides what to save).
//
// load: the project's stored tree and version, which documents are currently visible, the
//       pinned shared folder and current titles.
// commit: one call to onto_project_doc_tree_plan_apply_atomic, which writes the new folder
//       rows, the version-checked tree and any undo removals in a single transaction.
//
// Pass the signed-in user's client: the database decides write access from who is asking.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@buildos/shared-types';
import { buildChangedDocumentChildren, parseDocStructure } from './doc-structure.service';
import type { DocStructure } from './onto-api';
import {
	DocTreeVersionConflictError,
	type DocTreeCommit,
	type DocTreePlanStore,
	type DocTreeSnapshot
} from './doc-tree-plan.apply';

// Recognize these with docTreeErrorCode(error) from doc-tree-plan.apply, not `instanceof`.
export const DOC_TREE_PLAN_APPLY_RPC = 'onto_project_doc_tree_plan_apply_atomic' as const;

/** Thrown for a project the caller cannot read or that no longer exists. */
export class DocTreeProjectUnavailableError extends Error {
	readonly docTreeCode = 'doc_tree_project_unavailable' as const;
	constructor() {
		super('This project is not available.');
		this.name = 'DocTreeProjectUnavailableError';
	}
}

/** Thrown when the caller may read the project but not change its documents. */
export class DocTreeWriteAccessError extends Error {
	readonly docTreeCode = 'doc_tree_write_access' as const;
	constructor() {
		super('Edit access to this project is required.');
		this.name = 'DocTreeWriteAccessError';
	}
}

/**
 * The database answered and refused the save, so the transaction rolled back and nothing
 * changed. (A save that fails without an answer, such as a dropped connection, throws a plain
 * Error instead: its outcome is not known.)
 */
export class DocTreeSaveRejectedError extends Error {
	readonly docTreeCode = 'doc_tree_save_rejected' as const;
	readonly reason: string;
	constructor(reason: string) {
		super(`The document tree was not saved: ${reason}`);
		this.name = 'DocTreeSaveRejectedError';
		this.reason = reason;
	}
}

type DocumentRow = {
	id: string;
	title: string | null;
	state_key: string | null;
	deleted_at: string | null;
	archived_at: string | null;
};

export function createSupabaseDocTreePlanStore(client: SupabaseClient<Database>): DocTreePlanStore {
	// The tree each save was computed from, by version: commit needs it to work out which
	// documents' child lists changed.
	const loaded = new Map<number, DocStructure>();

	return {
		async load(projectId: string): Promise<DocTreeSnapshot> {
			const [projectResult, documentsResult] = await Promise.all([
				client
					.from('onto_projects')
					.select('doc_structure, shared_folder_document_id')
					.eq('id', projectId)
					.is('deleted_at', null)
					.maybeSingle(),
				client
					.from('onto_documents')
					.select('id, title, state_key, deleted_at, archived_at')
					.eq('project_id', projectId)
			]);
			if (projectResult.error) throw new Error(projectResult.error.message);
			if (!projectResult.data) throw new DocTreeProjectUnavailableError();
			if (documentsResult.error) throw new Error(documentsResult.error.message);

			const structure = parseDocStructure(projectResult.data.doc_structure);
			loaded.set(structure.version, structure);

			const live = new Set<string>();
			const titles = new Map<string, string>();
			for (const row of (documentsResult.data ?? []) as DocumentRow[]) {
				// Titles of archived and deleted documents too: a card names what went missing.
				if (typeof row.title === 'string' && row.title.trim())
					titles.set(row.id, row.title.trim());
				if (row.deleted_at || row.archived_at || row.state_key === 'archived') continue;
				live.add(row.id);
			}
			const sharedFolderId =
				typeof projectResult.data.shared_folder_document_id === 'string' &&
				live.has(projectResult.data.shared_folder_document_id)
					? projectResult.data.shared_folder_document_id
					: null;

			return {
				version: structure.version,
				root: structure.root,
				liveDocumentIds: live,
				pinnedDocumentIds: new Set(sharedFolderId ? [sharedFolderId] : []),
				sharedFolderId,
				titles
			};
		},

		async commit(commit: DocTreeCommit): Promise<{ version: number }> {
			const previous = loaded.get(commit.expectedVersion);
			if (!previous) {
				throw new Error('Document tree commit without a matching load.');
			}
			const next: DocStructure = {
				version: commit.expectedVersion + 1,
				root: commit.nextRoot
			};
			const { error } = await client.rpc(
				DOC_TREE_PLAN_APPLY_RPC as never,
				{
					p_project_id: commit.projectId,
					p_expected_version: commit.expectedVersion,
					p_next_structure: next,
					p_children_updates: buildChangedDocumentChildren(previous, next),
					p_create_folders: commit.createFolders.map((folder) => ({
						id: folder.id,
						title: folder.title,
						description: folder.description ?? ''
					})),
					p_remove_folder_ids: commit.removeFolderIds,
					p_changed_by: commit.actorId
				} as never
			);
			if (error) {
				const message = error.message ?? '';
				if (message.includes('doc_structure_version_conflict')) {
					throw new DocTreeVersionConflictError();
				}
				if (message.includes('doc_structure_access_denied'))
					throw new DocTreeWriteAccessError();
				// A Postgres or PostgREST code means the request reached the database and was
				// turned down. No code means it may never have arrived, or the answer was lost.
				if (typeof error.code === 'string' && error.code.trim())
					throw new DocTreeSaveRejectedError(message);
				throw new Error(`Failed to save the document tree: ${message}`);
			}
			return { version: next.version };
		}
	};
}
