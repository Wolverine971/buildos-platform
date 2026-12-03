// apps/web/src/lib/components/projects/desktop/desktop-model.test.ts
import { describe, expect, it } from 'vitest';
import { familyRow } from './desktop-model';

const kids = (count: number) => Array.from({ length: count }, (_, index) => `c${index}`);
const all = () => true;

describe('familyRow', () => {
	it('closed, is two tiles wide however many projects it holds', () => {
		expect(familyRow(kids(1), all, 7, false)).toEqual({ shown: ['c0'], span: 2 });
		expect(familyRow(kids(8), all, 7, false)).toEqual({
			shown: ['c0', 'c1', 'c2', 'c3'],
			span: 2
		});
	});

	it('closed, shows only nested projects that pass the filters', () => {
		expect(familyRow(kids(6), (child) => child !== 'c0', 7, false).shown).toEqual([
			'c1',
			'c2',
			'c3',
			'c4'
		]);
		expect(familyRow(kids(3), () => false, 7, false)).toEqual({ shown: [], span: 2 });
	});

	it('opened, shows everything and takes the full width once it has to wrap', () => {
		expect(familyRow(kids(8), all, 12, true)).toMatchObject({ span: 10 });
		const wrapped = familyRow(kids(8), () => false, 7, true);
		expect(wrapped.shown).toHaveLength(8);
		expect(wrapped.span).toBeNull();
	});

	it('takes the full width on a screen one tile wide', () => {
		expect(familyRow(kids(2), all, 1, false).span).toBeNull();
	});
});
