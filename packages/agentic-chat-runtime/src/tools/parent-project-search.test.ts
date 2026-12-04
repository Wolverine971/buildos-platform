// packages/agentic-chat-runtime/src/tools/parent-project-search.test.ts
//
// A search inside a sub-project also returns its parent project's matches. What these
// catch: the parent's matches mixed into (or replacing) the project's own; a parent the
// viewer cannot open being searched; a failed parent search failing the whole search; and
// the chat not being told to read the parent before saying something is not recorded.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const family = vi.hoisted(() => ({ fields: {} as Record<string, unknown> }));
vi.mock('./project-hierarchy-reads', () => ({
	loadProjectFamilyReadFields: vi.fn(async () => family.fields)
}));

import {
	PARENT_PROJECT_RESULT_LIMIT,
	parentProjectSearchMessage,
	withParentProjectResults
} from './parent-project-search';

const CHILD = 'child-project';
const PARENT = { id: 'parent-project', name: 'Climbing school' };

type Row = { id: string; project_id: string | null; project_name?: string | null };
const payload = (
	rows: Row[],
	message = `Found ${rows.length} BuildOS matches in this project.`
) => ({
	query: 'term start',
	results: rows,
	message
});
const rows = (prefix: string, count: number, project: string | null) =>
	Array.from({ length: count }, (_, index) => ({
		id: `${prefix}-${index}`,
		project_id: project
	}));

function context(options: { denied?: string[]; signal?: AbortSignal } = {}) {
	return {
		client: {} as never,
		signal: options.signal,
		access: {
			getActorId: vi.fn(async () => 'actor'),
			assertProjectAccess: vi.fn(async (id: string) => {
				if (options.denied?.includes(id)) throw new Error('Project not found');
			})
		} as never
	};
}

beforeEach(() => {
	family.fields = { parent: PARENT };
});

describe('withParentProjectResults', () => {
	it('adds the parent’s matches beside the project’s own, labeled with the parent', async () => {
		const own = payload(rows('own', 2, CHILD));
		const searchParent = vi.fn(async () => payload(rows('up', 8, null)));
		const result = await withParentProjectResults(
			context(),
			CHILD,
			async () => own,
			searchParent
		);

		expect(result.results).toEqual(own.results);
		expect(searchParent).toHaveBeenCalledWith(
			PARENT.id,
			PARENT_PROJECT_RESULT_LIMIT,
			expect.any(AbortSignal)
		);
		expect(result.parent_project).toMatchObject({
			project_id: PARENT.id,
			project_name: PARENT.name,
			total_returned: PARENT_PROJECT_RESULT_LIMIT
		});
		expect(result.parent_project!.results).toHaveLength(PARENT_PROJECT_RESULT_LIMIT);
		for (const row of result.parent_project!.results) {
			expect(row).toMatchObject({ project_id: PARENT.id, project_name: PARENT.name });
		}
		expect(result.message).toContain('Its parent project "Climbing school" also has 5 matches');
	});

	it('tells the chat to read the parent before saying something is not recorded', async () => {
		const result = await withParentProjectResults(
			context(),
			CHILD,
			async () => payload([]),
			async () => payload(rows('up', 1, PARENT.id))
		);
		expect(result.message).toContain(
			'Nothing in this project matched, but its parent project "Climbing school" has 1 match'
		);
		expect(result.message).toContain('before saying it is not recorded');
	});

	it('says the parent was searched when it has nothing either', async () => {
		const result = await withParentProjectResults(
			context(),
			CHILD,
			async () => payload([]),
			async () => payload([])
		);
		expect(result.parent_project?.results).toEqual([]);
		expect(result.message).toContain('was searched too and has no matches');
	});

	it('does not claim the parent has nothing when its meaning-based search did not finish', async () => {
		const result = await withParentProjectResults(
			context(),
			CHILD,
			async () => payload([]),
			async () => ({ ...payload([]), search_coverage: { semantic: 'timed_out' } })
		);
		expect(result.message).toContain('that does not show it is absent');
		expect(result.message).not.toContain('has no matches');
	});

	it('returns the project’s own results when the parent is too slow, and stops the parent search', async () => {
		const own = payload(rows('own', 2, CHILD));
		let parentSignal: AbortSignal | undefined;
		const result = await withParentProjectResults(
			context(),
			CHILD,
			async () => own,
			(_id, _limit, signal) => {
				parentSignal = signal;
				return new Promise<ReturnType<typeof payload>>(() => undefined);
			},
			{ budgetMs: 20 }
		);
		expect(result).toEqual(own);
		expect(parentSignal?.aborted).toBe(true);
	});

	it('leaves a project without a parent exactly as before', async () => {
		family.fields = {};
		const own = payload(rows('own', 2, CHILD));
		const searchParent = vi.fn();
		const result = await withParentProjectResults(
			context(),
			CHILD,
			async () => own,
			searchParent
		);
		expect(result).toEqual(own);
		expect(searchParent).not.toHaveBeenCalled();
	});

	it('never searches a parent the viewer cannot open', async () => {
		const own = payload(rows('own', 1, CHILD));
		const searchParent = vi.fn();
		const result = await withParentProjectResults(
			context({ denied: [PARENT.id] }),
			CHILD,
			async () => own,
			searchParent
		);
		expect(result).toEqual(own);
		expect(searchParent).not.toHaveBeenCalled();
	});

	it('still answers when the parent’s search fails', async () => {
		const own = payload(rows('own', 1, CHILD));
		const result = await withParentProjectResults(
			context(),
			CHILD,
			async () => own,
			async () => {
				throw new Error('search timed out');
			}
		);
		expect(result).toEqual(own);
	});

	it('fails as before when the project’s own search fails, without touching the parent', async () => {
		const searchParent = vi.fn();
		await expect(
			withParentProjectResults(
				context(),
				CHILD,
				async () => {
					throw new Error('Project not found');
				},
				searchParent
			)
		).rejects.toThrow('Project not found');
		expect(searchParent).not.toHaveBeenCalled();
	});

	it('stays cancelled when the turn is cancelled during the parent’s search', async () => {
		const stop = new AbortController();
		await expect(
			withParentProjectResults(
				context({ signal: stop.signal }),
				CHILD,
				async () => payload([]),
				async () => {
					stop.abort(new Error('turn cancelled'));
					return new Promise<ReturnType<typeof payload>>(() => undefined);
				}
			)
		).rejects.toThrow('turn cancelled');
	});

	it('does nothing extra for a search without a project', async () => {
		const own = payload(rows('own', 1, CHILD));
		const searchParent = vi.fn();
		expect(
			await withParentProjectResults(context(), undefined, async () => own, searchParent)
		).toBe(own);
		expect(searchParent).not.toHaveBeenCalled();
	});
});

describe('parentProjectSearchMessage', () => {
	it('counts in plain words', () => {
		expect(parentProjectSearchMessage('School', 1, 3)).toBe(
			'Its parent project "School" also has 1 match, under parent_project. Where the parent and this project differ, say so.'
		);
	});
});
