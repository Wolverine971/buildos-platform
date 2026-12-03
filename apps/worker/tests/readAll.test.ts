// apps/worker/tests/readAll.test.ts
import { describe, expect, it } from 'vitest';
import { readAllPages, readByIdChunks } from '../src/lib/utils/readAll';

const rows = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `r${i}` }));

describe('readAllPages', () => {
	it('keeps reading past the 1,000 row limit of one request', async () => {
		const all = rows(2_350);
		const ranges: Array<[number, number]> = [];
		const result = await readAllPages(async (from, to) => {
			ranges.push([from, to]);
			return { data: all.slice(from, to + 1), error: null };
		});
		expect(result.error).toBeNull();
		expect(result.data).toHaveLength(2_350);
		expect(ranges).toEqual([
			[0, 499],
			[500, 999],
			[1000, 1499],
			[1500, 1999],
			[2000, 2499]
		]);
	});

	it('stops at the first error and returns it', async () => {
		const result = await readAllPages(async (from) =>
			from === 0
				? { data: rows(500), error: null }
				: { data: null, error: { message: 'boom' } }
		);
		expect(result.error).toEqual({ message: 'boom' });
	});
});

describe('readByIdChunks', () => {
	it('splits a long ID list and pages inside a busy chunk', async () => {
		const ids = Array.from({ length: 320 }, (_, i) => `u${i}`);
		const chunkSizes: number[] = [];
		const result = await readByIdChunks(ids, async (chunk, from, to) => {
			if (from === 0) chunkSizes.push(chunk.length);
			// Four rows per person, so the first two chunks need a second page.
			const all = chunk.flatMap((id) => [1, 2, 3, 4].map((n) => ({ id: `${id}-${n}` })));
			return { data: all.slice(from, to + 1), error: null };
		});
		expect(chunkSizes).toEqual([150, 150, 20]);
		expect(result.data).toHaveLength(320 * 4);
		expect(new Set(result.data.map((row) => row.id)).size).toBe(320 * 4);
	});
});
