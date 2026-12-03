// apps/web/src/lib/components/projects/desktop/desktop-model.test.ts
import { describe, expect, it } from 'vitest';
import { folderFace } from './desktop-model';

const kids = (count: number) => Array.from({ length: count }, (_, index) => `c${index}`);
const all = () => true;

describe('folderFace', () => {
	it('draws up to five projects inside, all of them when they fit', () => {
		expect(folderFace(kids(1), all)).toEqual({ shown: ['c0'], more: 0 });
		expect(folderFace(kids(5), all)).toEqual({ shown: kids(5), more: 0 });
	});

	it('past five, draws four and counts the rest in the last slot', () => {
		expect(folderFace(kids(8), all)).toEqual({ shown: ['c0', 'c1', 'c2', 'c3'], more: 4 });
	});

	it('puts projects passing the filters first, keeping the others', () => {
		expect(folderFace(kids(3), (child) => child === 'c2').shown).toEqual(['c2', 'c0', 'c1']);
		expect(folderFace(kids(3), () => false).shown).toEqual(kids(3));
	});
});
