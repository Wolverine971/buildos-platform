// apps/web/src/lib/server/proposal-cards/document-changes.store.ts
//
// The reads and writes behind the document changes card, all as the signed-in person. Each
// write is one of the paths the app already uses for a single document: the shared gateway
// update and create (the ones chat edits go through, version-guarded) and the document tree's
// own archive and restore. A forged card can only do what that person could already do by
// editing these documents by hand.
import type { AgentCallScope } from '@buildos/shared-types';
import { runGatewayWriteOp } from '@buildos/shared-agent-ops/gateway/op-execution-gateway';
import {
	addDocumentToTree,
	archiveDocumentInTree,
	collectDocIds,
	findNodeById,
	getDocTree,
	restoreDocumentInTree
} from '$lib/services/ontology/doc-structure.service';
import type { Client } from './types';

export type StoredDocument = {
	id: string;
	title: string;
	body: string;
	updated_at: string;
	/**
	 * In the archive. Archiving sets state_key to "archived" and can leave archived_at
	 * empty, so the state is the test, never the timestamp alone (the first live run of
	 * this card's Undo read the timestamp and left an archived document archived).
	 */
	archived: boolean;
	state_key: string | null;
};

/** Where a document sat in the project's document tree: its folder and its place in it. */
export type DocumentPlacement = { parentId: string | null; position: number };

export type DocumentWriteOutcome =
	| {
			status: 'ok';
			documentId: string;
			/** Archive only: where it sat, so Undo can put it back there. */
			placement?: DocumentPlacement | null;
	  }
	/** The document is no longer the version this write was meant for. Nothing was written. */
	| { status: 'changed' }
	| { status: 'forbidden' }
	| { status: 'failed' };

export type DocumentChangesStore = {
	/** Live and archived documents of the project, by id. Deleted ones are simply absent. */
	load(projectId: string, ids: readonly string[]): Promise<Map<string, StoredDocument>>;
	/** `content` null changes the title only. */
	rewrite(input: {
		projectId: string;
		documentId: string;
		content: string | null;
		title: string | null;
		expectedUpdatedAt: string;
	}): Promise<DocumentWriteOutcome>;
	create(input: {
		projectId: string;
		title: string;
		content: string;
		parentId: string | null;
	}): Promise<DocumentWriteOutcome>;
	/** Archives this one document; anything filed under it moves up a level. */
	archive(input: {
		projectId: string;
		documentId: string;
		expectedUpdatedAt: string;
	}): Promise<DocumentWriteOutcome>;
	/** Brings it out of the archive and back to where it sat, when that is known. */
	restore(input: {
		projectId: string;
		documentId: string;
		restoreState: string;
		expectedUpdatedAt: string;
		placement: DocumentPlacement | null;
	}): Promise<DocumentWriteOutcome>;
};

/** The body a document row carries (`content`, or the legacy `props.body_markdown` mirror). */
export function storedDocumentBody(row: { content?: unknown; props?: unknown }): string {
	if (typeof row.content === 'string') return row.content;
	const props = row.props as { body_markdown?: unknown } | null;
	return props && typeof props === 'object' && typeof props.body_markdown === 'string'
		? props.body_markdown
		: '';
}

function versionConflict(error: unknown): boolean {
	const message = error instanceof Error ? error.message : '';
	return (
		message.startsWith('Document version conflict') ||
		message.startsWith('Structure version conflict')
	);
}

export function createSupabaseDocumentChangesStore(params: {
	client: Client;
	userId: string;
	sessionId: string;
}): DocumentChangesStore {
	const { client, userId, sessionId } = params;
	let actorId: Promise<string> | null = null;
	const actor = () => {
		actorId ??= (async () => {
			const { data, error } = await client.rpc('ensure_actor_for_user', {
				p_user_id: userId
			});
			if (error || typeof data !== 'string') throw new Error('actor_unavailable');
			return data;
		})();
		return actorId;
	};
	const scope = (
		projectId: string,
		op: 'onto.document.update' | 'onto.document.create'
	): AgentCallScope => ({
		mode: 'read_write',
		allowed_ops: [op],
		project_ids: [projectId],
		write_project_ids: [projectId]
	});
	const fromGateway = (
		result: Awaited<ReturnType<typeof runGatewayWriteOp>>,
		fallbackId: string
	): DocumentWriteOutcome => {
		if (result.ok) {
			const document = (result.data as { document?: { id?: unknown } } | undefined)?.document;
			return {
				status: 'ok',
				documentId: typeof document?.id === 'string' ? document.id : fallbackId
			};
		}
		const code = result.error?.code;
		if (
			result.error?.details?.confirmation_changed === true ||
			code === 'CONFLICT' ||
			code === 'NOT_FOUND'
		)
			return { status: 'changed' };
		if (code === 'FORBIDDEN') return { status: 'forbidden' };
		return { status: 'failed' };
	};

	return {
		async load(projectId, ids) {
			const found = new Map<string, StoredDocument>();
			if (ids.length === 0) return found;
			const { data, error } = await client
				.from('onto_documents')
				.select('id, title, content, props, updated_at, archived_at, state_key')
				.eq('project_id', projectId)
				.in('id', [...new Set(ids)])
				.is('deleted_at', null);
			if (error) throw new Error(error.message);
			for (const row of data ?? []) {
				found.set(row.id, {
					id: row.id,
					title: String(row.title ?? ''),
					body: storedDocumentBody(row),
					updated_at: String(row.updated_at),
					archived: Boolean(row.archived_at) || row.state_key === 'archived',
					state_key: row.state_key ?? null
				});
			}
			return found;
		},

		async rewrite({ projectId, documentId, content, title, expectedUpdatedAt }) {
			try {
				const result = await runGatewayWriteOp({
					admin: client as never,
					userId,
					scope: scope(projectId, 'onto.document.update'),
					op: 'onto.document.update',
					args: {
						document_id: documentId,
						...(content !== null
							? {
									content,
									update_strategy: 'replace',
									// The person saw the before and after and approved the cut.
									allow_large_deletion: true
								}
							: {}),
						...(title !== null ? { title } : {})
					},
					chatSessionId: sessionId,
					// Never rebase: the exact version the person approved against, or nothing.
					documentWriteGuard: { documentId, projectId, updatedAt: expectedUpdatedAt }
				});
				return fromGateway(result, documentId);
			} catch {
				return { status: 'failed' };
			}
		},

		async create({ projectId, title, content, parentId }) {
			try {
				const result = await runGatewayWriteOp({
					admin: client as never,
					userId,
					scope: scope(projectId, 'onto.document.create'),
					op: 'onto.document.create',
					args: {
						project_id: projectId,
						title,
						content,
						...(parentId ? { parent_id: parentId } : {})
					},
					chatSessionId: sessionId
				});
				const outcome = fromGateway(result, '');
				return outcome.status === 'ok' && !outcome.documentId
					? { status: 'failed' }
					: outcome;
			} catch {
				return { status: 'failed' };
			}
		},

		async archive({ projectId, documentId, expectedUpdatedAt }) {
			// Archiving takes the document out of the tree, so note its place first.
			let placement: DocumentPlacement | null = null;
			try {
				const { structure } = await getDocTree(client, projectId, {
					includeDocuments: false
				});
				const found = findNodeById(structure.root, documentId);
				if (found)
					placement = { parentId: found.parent?.id ?? null, position: found.index };
			} catch {
				// Without it Undo still restores the document, just not into its old folder.
			}
			try {
				await archiveDocumentInTree(
					client,
					projectId,
					documentId,
					{ mode: 'promote_children', expectedUpdatedAt },
					await actor()
				);
				return { status: 'ok', documentId, placement };
			} catch (error) {
				return versionConflict(error) ? { status: 'changed' } : { status: 'failed' };
			}
		},

		async restore({ projectId, documentId, restoreState, expectedUpdatedAt, placement }) {
			try {
				await restoreDocumentInTree(
					client,
					projectId,
					documentId,
					{ restoreStateKey: restoreState, expectedUpdatedAt },
					await actor()
				);
			} catch (error) {
				return versionConflict(error) ? { status: 'changed' } : { status: 'failed' };
			}
			// Restoring leaves it out of the tree. Put it back where it sat; if its folder is
			// gone it lands at the top level. The document is restored either way.
			if (placement) {
				try {
					const { structure } = await getDocTree(client, projectId, {
						includeDocuments: false
					});
					if (!collectDocIds(structure.root).has(documentId))
						await addDocumentToTree(
							client,
							projectId,
							documentId,
							{ parentId: placement.parentId, position: placement.position },
							await actor()
						);
				} catch {
					// Restored but loose: it shows among the project's unfiled documents.
				}
			}
			return { status: 'ok', documentId };
		}
	};
}
