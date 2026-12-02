// apps/web/src/lib/attachments/stagger-in.test.ts
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _endStaggerBootForTests, staggerIn, STAGGER_SPREAD_MS } from './stagger-in';

function mountItems(count: number) {
	const nodes = Array.from({ length: count }, () => {
		const node = document.createElement('li');
		node.animate = vi.fn() as unknown as HTMLElement['animate'];
		document.body.append(node);
		staggerIn()(node);
		return node;
	});
	return nodes;
}

const delays = (nodes: HTMLElement[]) =>
	nodes.map(
		(node) => (vi.mocked(node.animate).mock.calls[0]?.[1] as KeyframeAnimationOptions)?.delay
	);

const flushMicrotasks = () => new Promise<void>((resolve) => queueMicrotask(resolve));

describe('staggerIn', () => {
	beforeEach(() => {
		document.body.innerHTML = '';
		vi.stubGlobal('matchMedia', () => ({ matches: false }));
	});
	afterEach(() => vi.unstubAllGlobals());

	it('leaves rows that render while the page boots alone, so nothing visible replays', async () => {
		const nodes = mountItems(3);
		await flushMicrotasks();
		expect(nodes.every((node) => vi.mocked(node.animate).mock.calls.length === 0)).toBe(true);
	});

	it('brings items that arrive later in one by one, in order', async () => {
		_endStaggerBootForTests();
		const nodes = mountItems(4);
		await flushMicrotasks();
		expect(delays(nodes)).toEqual([0, 55, 110, 165]);
	});

	it('finishes a long list within about a second', async () => {
		_endStaggerBootForTests();
		const nodes = mountItems(60);
		await flushMicrotasks();
		const last = delays(nodes).at(-1)!;
		expect(last).toBeLessThanOrEqual(STAGGER_SPREAD_MS);
		expect(last).toBeGreaterThan(STAGGER_SPREAD_MS * 0.9);
	});

	it('starts a second batch from the top, so new items do not wait behind old ones', async () => {
		_endStaggerBootForTests();
		mountItems(5);
		await flushMicrotasks();
		const second = mountItems(2);
		await flushMicrotasks();
		expect(delays(second)).toEqual([0, 55]);
	});

	it('skips the motion for people who turned animations off', async () => {
		_endStaggerBootForTests();
		vi.stubGlobal('matchMedia', () => ({ matches: true }));
		const nodes = mountItems(3);
		await flushMicrotasks();
		expect(nodes.every((node) => vi.mocked(node.animate).mock.calls.length === 0)).toBe(true);
	});
});
