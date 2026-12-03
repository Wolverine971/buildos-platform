// apps/web/src/lib/components/projects/desktop/card-arrival.test.ts
import { afterEach, describe, expect, it } from 'vitest';
import {
	clearCardArrival,
	stashCardArrival,
	takeCardArrival,
	withoutArrival
} from './card-arrival';

const url = (search: string) => new URL(`https://buildos.test/projects${search}`);

describe('card arrival', () => {
	afterEach(() => {
		clearCardArrival('a');
		clearCardArrival('b');
	});

	it('moves a link’s one-time extras out of the address and gives them to its project once', () => {
		const landing = url('?view=work&share=1&joined=1&state=all');
		expect(stashCardArrival('a', landing)).toBe(true);
		expect(landing.search).toBe('?state=all');

		// Another project's card gets nothing (the reviewed bug: B opened A's Share window).
		expect(takeCardArrival('b', ['view', 'share']).size).toBe(0);
		const taken = takeCardArrival('a', ['view', 'share']);
		expect(taken.get('view')).toBe('work');
		expect(taken.get('share')).toBe('1');
		// Each is handed out once; the rest waits for its own reader.
		expect(takeCardArrival('a', ['view']).size).toBe(0);
		expect(takeCardArrival('a', ['joined']).get('joined')).toBe('1');
	});

	it('leaves /projects’ own admin graph view alone', () => {
		const landing = url('?view=graph');
		expect(stashCardArrival('a', landing)).toBe(false);
		expect(landing.search).toBe('?view=graph');
		expect(withoutArrival(url('?view=graph&calendar=setup')).search).toBe('?view=graph');
	});

	it('drops what a closed card never used', () => {
		stashCardArrival('a', url('?entity=plan&entity_id=p1'));
		clearCardArrival('a');
		expect(takeCardArrival('a', ['entity']).size).toBe(0);
	});
});
