// apps/web/src/lib/server/artifacts/artifact.service.ts
//
// Reading and changing saved artifacts (interactive pages kept in a project) for the
// full-size page (/artifacts/[id]), the window over the chat or the project, and a project's
// Artifacts shelf. Everything runs as the signed-in person: row security
// decides what they can read, and the onto_artifact_* functions decide what they can change
// (migration 20261216120000_onto_artifacts).
//
// A page's body is returned as text for the locked frame (ArtifactFrame). It is never
// rendered into a BuildOS page.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@buildos/shared-types';
import type {
	ArtifactListItem,
	ArtifactVersionSummary,
	ArtifactView
} from '$lib/components/artifacts/artifact-view';

type Client = SupabaseClient<Database>;

export type { ArtifactListItem, ArtifactVersionSummary, ArtifactView };

export type ArtifactActionResult =
	| { ok: true; version?: number }
	| { ok: false; status: 403 | 404 | 500; message: string };

const VERSION_LIST_LIMIT = 200;
const SHELF_LIMIT = 100;

/** A project's artifacts, most recently changed first. Removed ones are hidden by row security. */
export async function listProjectArtifacts(
	client: Client,
	projectId: string
): Promise<ArtifactListItem[]> {
	const { data, error } = await client
		.from('onto_artifacts')
		.select('id, title, head_version, updated_at')
		.eq('project_id', projectId)
		.is('deleted_at', null)
		.order('updated_at', { ascending: false })
		.limit(SHELF_LIMIT);
	if (error) throw new Error(`Could not load the artifacts: ${error.message}`);
	return (data ?? []).map((row) => ({
		id: row.id,
		title: row.title,
		head_version: row.head_version,
		updated_at: row.updated_at
	}));
}

/**
 * The artifact, its version list and one version's page. null when it is not there or the
 * person cannot read it (row security hides both the same way).
 */
export async function loadArtifactView(
	client: Client,
	artifactId: string,
	versionNumber: number | null
): Promise<ArtifactView | null> {
	const artifact = await client
		.from('onto_artifacts')
		.select('id, title, origin, head_version, project_id')
		.eq('id', artifactId)
		.maybeSingle();
	if (artifact.error) throw new Error(`Could not load the artifact: ${artifact.error.message}`);
	if (!artifact.data) return null;
	const row = artifact.data;

	const [project, versions, canEdit] = await Promise.all([
		client.from('onto_projects').select('id, name').eq('id', row.project_id).maybeSingle(),
		client
			.from('onto_artifact_versions')
			.select('number, title, request, change_source, restore_of_version, created_at')
			.eq('artifact_id', row.id)
			.order('number', { ascending: false })
			.limit(VERSION_LIST_LIMIT),
		client.rpc('current_actor_has_project_access', {
			p_project_id: row.project_id,
			p_required_access: 'write'
		})
	]);
	if (versions.error) throw new Error(`Could not load the versions: ${versions.error.message}`);
	const list = versions.data ?? [];
	if (!project.data || list.length === 0) return null;

	// An unknown version number falls back to the current one.
	const wanted =
		versionNumber !== null && list.some((version) => version.number === versionNumber)
			? versionNumber
			: row.head_version;
	const shown = await client
		.from('onto_artifact_versions')
		.select('number, title, body, data, data_source, created_at')
		.eq('artifact_id', row.id)
		.eq('number', wanted)
		.maybeSingle();
	if (shown.error) throw new Error(`Could not load the page: ${shown.error.message}`);
	if (!shown.data) return null;

	return {
		id: row.id,
		title: row.title,
		origin: row.origin === 'external' ? 'external' : 'internal',
		head_version: row.head_version,
		project: { id: project.data.id, name: project.data.name },
		can_edit: canEdit.data === true,
		versions: list.map((version) => ({
			number: version.number,
			title: version.title,
			request: version.request,
			change_source: version.change_source === 'restore' ? 'restore' : 'chat',
			restore_of_version: version.restore_of_version,
			created_at: version.created_at
		})),
		shown: {
			number: shown.data.number,
			title: shown.data.title,
			body: shown.data.body,
			data_json: JSON.stringify(shown.data.data ?? {}),
			data_source: shown.data.data_source === 'project' ? 'project' : 'none',
			created_at: shown.data.created_at
		}
	};
}

type RpcResult = { status?: string; version?: number };

function refused(status: string | undefined, what: string): ArtifactActionResult {
	if (status === 'project_unavailable')
		return {
			ok: false,
			status: 403,
			message: `${what} needs edit access to this project. Nothing changed.`
		};
	if (status === 'not_found')
		return { ok: false, status: 404, message: 'That artifact or version is no longer there.' };
	return { ok: false, status: 500, message: 'That didn’t work. Nothing changed.' };
}

/** Copies an older version forward as the newest. Nothing is overwritten. */
export async function restoreArtifactVersion(
	client: Client,
	artifactId: string,
	version: number
): Promise<ArtifactActionResult> {
	const { data, error } = await client.rpc('onto_artifact_restore_version', {
		p_artifact_id: artifactId,
		p_version: version
	});
	if (error) return refused(undefined, 'Bringing a version back');
	const result = (data ?? {}) as RpcResult;
	if (result.status === 'restored' || result.status === 'already_current')
		return { ok: true, version: result.version };
	return refused(result.status, 'Bringing a version back');
}

/** Removes an artifact from its project (its versions are kept), or puts it back. */
export async function setArtifactDeleted(
	client: Client,
	artifactId: string,
	deleted: boolean
): Promise<ArtifactActionResult> {
	const { data, error } = await client.rpc('onto_artifact_set_deleted', {
		p_artifact_id: artifactId,
		p_deleted: deleted
	});
	if (error) return refused(undefined, 'Removing an artifact');
	const result = (data ?? {}) as RpcResult;
	if (result.status === 'deleted' || result.status === 'restored') return { ok: true };
	return refused(result.status, 'Removing an artifact');
}
