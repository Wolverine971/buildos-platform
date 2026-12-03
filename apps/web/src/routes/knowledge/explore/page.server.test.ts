// apps/web/src/routes/knowledge/explore/page.server.test.ts
//
// The explorer page's load.
//   failure                                              trigger
//   the page opens on nothing for a new visit            no id in the address: their own entry
//   someone with no entry yet sees "not found"           no own entry: empty, not missing
//   a mistyped or foreign id throws an error page        bad id / nothing back: missing
//   a failed read takes the whole page down              a throw: unavailable, and logged
//   a signed-out visitor sees someone's graph            no session: sent to sign in
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { loadExplore, findOwnEntryId } = vi.hoisted(() => ({
	loadExplore: vi.fn(),
	findOwnEntryId: vi.fn()
}));
vi.mock('$lib/server/knowledge/explore.server', () => ({ loadExplore, findOwnEntryId }));

import type { PageServerLoad } from './$types';
import { load } from './+page.server';

const USER = '11111111-1111-4111-8111-111111111111';
const ENTRY = '22222222-2222-4222-8222-222222222222';
const OWN = '33333333-3333-4333-8333-333333333333';
const PAYLOAD = { center: { id: ENTRY }, groups: [], totals: {}, notes: [] };

function event(search: string, user: { id: string } | null = { id: USER }) {
	const supabase = { marker: 'their own client' };
	return {
		supabase,
		event: {
			url: new URL(`https://build-os.com/knowledge/explore${search}`),
			locals: { supabase, safeGetSession: vi.fn().mockResolvedValue({ user }) }
		} as unknown as Parameters<PageServerLoad>[0]
	};
}

beforeEach(() => {
	loadExplore.mockReset();
	findOwnEntryId.mockReset();
});

describe('explorer page load', () => {
	it.each([
		['e', 'e'],
		['project', 'project'],
		['task', 'task'],
		['doc', 'doc']
	])('puts the thing named by ?%s= in the middle', async (name, param) => {
		loadExplore.mockResolvedValue(PAYLOAD);
		const { event: e, supabase } = event(`?${name}=${ENTRY}`);

		expect(await load(e)).toEqual({ explore: PAYLOAD, missing: false, unavailable: false });
		expect(loadExplore).toHaveBeenCalledWith({
			db: supabase,
			userId: USER,
			target: { param, id: ENTRY }
		});
		expect(findOwnEntryId).not.toHaveBeenCalled();
	});

	it('opens on their own entry when the address names nothing', async () => {
		findOwnEntryId.mockResolvedValue(OWN);
		loadExplore.mockResolvedValue(PAYLOAD);
		const { event: e, supabase } = event('');

		expect(await load(e)).toEqual({ explore: PAYLOAD, missing: false, unavailable: false });
		expect(findOwnEntryId).toHaveBeenCalledWith(supabase, USER);
		expect(loadExplore).toHaveBeenCalledWith({
			db: supabase,
			userId: USER,
			target: { param: 'e', id: OWN }
		});
	});

	it('shows the empty state, not "not found", when they have no entry of their own', async () => {
		findOwnEntryId.mockResolvedValue(null);

		expect(await load(event('').event)).toEqual({
			explore: null,
			missing: false,
			unavailable: false
		});
		expect(loadExplore).not.toHaveBeenCalled();
	});

	it('says missing for an id that is not an id, without reading anything', async () => {
		expect(await load(event('?e=not-an-id').event)).toEqual({
			explore: null,
			missing: true,
			unavailable: false
		});
		expect(await load(event('?task=').event)).toMatchObject({ missing: true });
		expect(loadExplore).not.toHaveBeenCalled();
		expect(findOwnEntryId).not.toHaveBeenCalled();
	});

	it('says missing when two things are named at once', async () => {
		expect(await load(event(`?e=${ENTRY}&project=${OWN}`).event)).toMatchObject({
			explore: null,
			missing: true
		});
		expect(loadExplore).not.toHaveBeenCalled();
	});

	it('says missing when the thing does not exist or is not theirs to see', async () => {
		loadExplore.mockResolvedValue(null);

		expect(await load(event(`?project=${ENTRY}`).event)).toEqual({
			explore: null,
			missing: true,
			unavailable: false
		});
	});

	it('says unavailable, and logs, when a read throws', async () => {
		const failure = new Error('database is down');
		loadExplore.mockRejectedValue(failure);
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

		expect(await load(event(`?e=${ENTRY}`).event)).toEqual({
			explore: null,
			missing: false,
			unavailable: true
		});
		expect(logged).toHaveBeenCalledWith('[knowledge] explore load failed', failure);

		findOwnEntryId.mockRejectedValue(failure);
		expect(await load(event('').event)).toMatchObject({ explore: null, unavailable: true });
		logged.mockRestore();
	});

	it('sends a signed-out visitor to sign in and back', async () => {
		await expect(load(event(`?e=${ENTRY}`, null).event)).rejects.toMatchObject({
			status: 303,
			location: `/auth/login?redirect=${encodeURIComponent(`/knowledge/explore?e=${ENTRY}`)}`
		});
		expect(loadExplore).not.toHaveBeenCalled();
	});
});
