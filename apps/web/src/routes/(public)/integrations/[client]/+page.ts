// apps/web/src/routes/(public)/integrations/[client]/+page.ts
import { error } from '@sveltejs/kit';
import { clients } from '../clients';
import type { EntryGenerator, PageLoad } from './$types';

export const prerender = true;
export const entries: EntryGenerator = () => clients.map(({ slug: client }) => ({ client }));

export const load: PageLoad = ({ params }) => {
	const client = clients.find((item) => item.slug === params.client);
	if (!client) error(404, 'Unknown agent setup guide');
	return { client };
};
