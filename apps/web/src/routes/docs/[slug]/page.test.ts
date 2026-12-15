// apps/web/src/routes/docs/[slug]/page.test.ts
import { expect, it } from 'vitest';
import { listDocSections } from '$lib/utils/docs';
import { load } from './+page';

function guide(slug: string) {
	return load({ params: { slug } } as never);
}

it('loads every indexed guide with its own content, reading time and neighbors', async () => {
	const index = listDocSections();
	const pages = await Promise.all(index.map(({ slug }) => guide(slug)));
	for (const [i, page] of pages.entries()) {
		expect(page).toMatchObject({
			doc: index[i],
			Content: expect.any(Function),
			prev: index[i - 1] ?? null,
			next: index[i + 1] ?? null
		});
	}
	const minutes = (slug: string) =>
		pages.find((page) => page?.doc.slug === slug)?.doc.readingTime;
	expect(minutes('reference')).toBe(1);
	expect(minutes('connect-agents')).toBeGreaterThan(5);
});

it('rejects an unknown guide with a 404', async () => {
	await expect(guide('missing-guide')).rejects.toMatchObject({ status: 404 });
});
