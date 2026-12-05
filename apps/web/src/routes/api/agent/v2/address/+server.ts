// apps/web/src/routes/api/agent/v2/address/+server.ts
//
// "Open a chat about this id." Answers what the id is and where it sits, plus the launch
// props the chat window should open with. Reads only, through the signed-in person's own
// client, so an id they cannot read looks exactly like an id that does not exist.

import type { RequestHandler } from './$types';
import {
	KNOWLEDGE_KIND_DEFINITIONS,
	type KnowledgeKind
} from '@buildos/shared-agent-ops/knowledge';
import {
	resolveWhereItSits,
	type SupabaseLike,
	type WhereItSits
} from '@buildos/shared-agent-ops/ontology/where-it-sits';
import {
	isChatAddressId,
	isPlaceKind,
	launchPropsForPlace,
	type PlaceFacts
} from '$lib/components/agent/chat-address';
import { ApiResponse } from '$lib/utils/api-response';

/** The answer depends on who is asking and on live data: never cached. */
function privately(response: Response): Response {
	response.headers.set('Cache-Control', 'private, no-store');
	return response;
}

async function readKind(client: SupabaseLike, table: string, id: string): Promise<string | null> {
	const { data, error } = await client.from(table).select('kind').eq('id', id).maybeSingle();
	if (error) throw new Error(`Could not read ${table}: ${error.message ?? 'unknown error'}`);
	return typeof data?.kind === 'string' ? data.kind : null;
}

/**
 * The two things the launch needs that the lookup does not return: whether a project is the
 * Workspace, and what a knowledge entry is (a person, an organization and so on).
 */
async function readPlaceFacts(client: SupabaseLike, place: WhereItSits): Promise<PlaceFacts> {
	if (place.kind === 'project') {
		return { isWorkspace: (await readKind(client, 'onto_projects', place.id)) === 'workspace' };
	}
	if (place.kind === 'knowledge_entry') {
		const kind = await readKind(client, 'knowledge_entities', place.id);
		return kind && Object.hasOwn(KNOWLEDGE_KIND_DEFINITIONS, kind)
			? { knowledgeKind: kind as KnowledgeKind }
			: {};
	}
	return {};
}

export const GET: RequestHandler = async ({ url, locals: { supabase, safeGetSession } }) => {
	const { user } = await safeGetSession();
	if (!user?.id) return privately(ApiResponse.unauthorized());

	const id = url.searchParams.get('id')?.trim() ?? '';
	if (!isChatAddressId(id)) return privately(ApiResponse.badRequest('id must be a UUID'));

	const kind = url.searchParams.get('kind')?.trim() || undefined;
	if (kind !== undefined && !isPlaceKind(kind)) {
		return privately(ApiResponse.badRequest('kind is not one this lookup knows'));
	}

	try {
		const places = await resolveWhereItSits(supabase, [{ id, kind }]);
		const place = places.get(id.toLowerCase());
		if (!place) return privately(ApiResponse.notFound('Item'));

		const launch = launchPropsForPlace(place, await readPlaceFacts(supabase, place));
		if (!launch) return privately(ApiResponse.notFound('Item'));

		return privately(ApiResponse.success({ place, launch }));
	} catch (error) {
		return privately(ApiResponse.internalError(error, 'Could not look up this item'));
	}
};
