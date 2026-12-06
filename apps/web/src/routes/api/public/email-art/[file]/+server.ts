// apps/web/src/routes/api/public/email-art/[file]/+server.ts
//
// GET → the pictures in the invited-friend welcome emails (email apps need a real PNG):
//   agents.png              the AI apps that connect to BuildOS
//   team.png                invite your friends, your agents, your friends' agents
//   invite.png?d=…&s=…      one invite drawn as a picture; the address is signed at send time
// Drawn from code in email-art.ts. Anything unsigned, tampered or unknown is a 404.

import type { RequestHandler } from './$types';
import { error } from '@sveltejs/kit';
import { renderAgentsArt, renderInviteArt, renderTeamArt } from '$lib/server/email-art/email-art';
import { readInviteArt } from '$lib/server/email-art/email-art-links';

function png(body: Buffer): Response {
	return new Response(new Uint8Array(body), {
		headers: {
			'content-type': 'image/png',
			// What a signed address draws never changes, so it can be cached for good.
			'cache-control': 'public, max-age=86400, s-maxage=604800, immutable'
		}
	});
}

export const GET: RequestHandler = async ({ params, url }) => {
	if (params.file === 'agents.png') return png(await renderAgentsArt());
	if (params.file === 'team.png') return png(await renderTeamArt());
	if (params.file === 'invite.png') {
		const art = readInviteArt(url.searchParams.get('d'), url.searchParams.get('s'));
		if (!art) throw error(404, 'No picture here');
		return png(await renderInviteArt(art));
	}
	throw error(404, 'No picture here');
};
