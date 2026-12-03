// packages/shared-agent-ops/src/ontology/doc-tree-plan.property.test.ts
//
// Hundreds of random trees and random plans. The promise being checked: whatever a model
// sends, no document is ever lost or doubled, untouched documents do not move, and undo puts
// the tree back exactly. A failure prints its seed so it can be replayed.
import { describe, expect, it } from 'vitest';
import type { DocTreeNode } from './onto-api';
import {
	buildInverseDocTreePlan,
	computeDocTreePlan,
	verifyDocTreeIntegrity,
	type DocTreePlan
} from './doc-tree-plan';
import {
	allIds,
	deepFreeze,
	folderId,
	parentMap,
	pick,
	randomTree,
	randomValidPlan,
	render,
	seeded,
	type Rng
} from './doc-tree-plan.test-helpers';

const RUNS = 400;

const childOrder = (root: readonly DocTreeNode[]) => {
	const lists = new Map<string, string[]>();
	const walk = (nodes: readonly DocTreeNode[], parent: string) => {
		lists.set(
			parent,
			nodes.map((node) => node.id)
		);
		for (const node of nodes) walk(node.children ?? [], node.id);
	};
	walk(root, '');
	return lists;
};

describe('random valid plans on random trees', () => {
	it(`holds every guarantee across ${RUNS} seeds`, () => {
		for (let seed = 1; seed <= RUNS; seed += 1) {
			const rng = seeded(seed);
			const root = deepFreeze(randomTree(rng, 5 + Math.floor(rng() * 60), 4));
			const plan = randomValidPlan(rng, root);
			const result = computeDocTreePlan(root, plan, { folderId });
			const context = `seed ${seed}\nplan ${JSON.stringify(plan)}\nerrors ${JSON.stringify(result.errors)}`;

			expect(result.ok, context).toBe(true);

			// 1. Nothing lost, nothing doubled, nothing unexpected, cached fields intact.
			const createdIds = result.created.map((entry) => entry.id);
			expect(verifyDocTreeIntegrity(root, result.root, { createdIds }), context).toEqual([]);
			const before = allIds(root);
			const after = allIds(result.root);
			expect(new Set(after).size, context).toBe(after.length);
			expect([...after].sort(), context).toEqual([...before, ...createdIds].sort());

			// 2. Every placement landed where it was sent.
			const parents = parentMap(result.root);
			for (const placement of plan.placements ?? []) {
				const wanted = placement.top_level
					? null
					: placement.parent_ref
						? folderId(placement.parent_ref)
						: (placement.parent_id as string);
				expect(
					parents.get(placement.document_id),
					`${context}\n${placement.document_id}`
				).toBe(wanted);
			}

			// 3. Documents the plan did not mention keep their parent, and keep their order
			//    relative to each other.
			const mentioned = new Set((plan.placements ?? []).map((p) => p.document_id));
			const originalParents = parentMap(root);
			for (const id of before) {
				if (!mentioned.has(id))
					expect(parents.get(id), `${context}\n${id}`).toBe(originalParents.get(id));
			}
			const originalLists = childOrder(root);
			for (const [parent, list] of childOrder(result.root)) {
				const stayed = list.filter((id) => !mentioned.has(id) && !createdIds.includes(id));
				const originally = (originalLists.get(parent) ?? []).filter(
					(id) => !mentioned.has(id)
				);
				expect(stayed, `${context}\nlist ${parent}`).toEqual(originally);
			}

			// 4. Undo restores the tree exactly: same shape, same order numbers, same fields.
			const back = computeDocTreePlan(result.root, buildInverseDocTreePlan(result), {
				folderId
			});
			if (result.moved.length + result.created.length > 0) {
				expect(back.ok, context).toBe(true);
				expect(back.root, context).toEqual(root);
			}

			// 5. Replaying the plan on its own result is a no-op (double click, retried request),
			//    unless the plan uses explicit positions, which may legitimately re-slot.
			const positional = (plan.placements ?? []).some((p) => p.position !== undefined);
			if (!positional) {
				const again = computeDocTreePlan(result.root, plan, { folderId });
				expect(again.ok, context).toBe(true);
				expect(render(again.root), context).toBe(render(result.root));
			}
		}
	});
});

function randomJunkPlan(rng: Rng, root: readonly DocTreeNode[]): DocTreePlan {
	// Mostly sensible, with the slips a model makes: a made-up id, a parent it forgot, the same
	// document twice, a folder inside its own contents, a ref that was never declared.
	const ids = allIds(root);
	const anyId = () =>
		rng() < 0.95 && ids.length ? pick(rng, ids) : pick(rng, ['ghost', '', 'new-f0']);
	const folderCount = Math.floor(rng() * 3);
	const refs = Array.from({ length: folderCount }, (_, i) =>
		rng() < 0.94 ? `f${i}` : pick(rng, ['bad ref', '', 'f0'])
	);
	const target = () => {
		const roll = rng();
		if (roll < 0.4) return { parent_id: anyId() };
		if (roll < 0.7)
			return { parent_ref: refs.length && rng() < 0.93 ? pick(rng, refs) : 'undeclared' };
		if (roll < 0.95) return { top_level: true };
		if (roll < 0.98) return {};
		return { parent_id: anyId(), top_level: true };
	};
	return {
		folders: refs.map((ref) => ({
			ref,
			title: rng() < 0.94 ? `Folder ${ref}` : pick(rng, ['', '  ', 'x'.repeat(200)]),
			...target()
		})),
		placements: Array.from({ length: 1 + Math.floor(rng() * 5) }, () => ({
			document_id: anyId(),
			...target(),
			...(rng() < 0.25
				? { position: rng() < 0.9 ? Math.floor(rng() * 5) : pick(rng, [-1, 2.5]) }
				: {})
		}))
	};
}

describe('random careless plans (cycles, ghosts, duplicates, missing targets)', () => {
	it(`either applies cleanly or is refused whole, across ${RUNS} seeds`, () => {
		let applied = 0;
		let refused = 0;
		for (let seed = 1; seed <= RUNS; seed += 1) {
			const rng = seeded(seed * 7919);
			const root = deepFreeze(randomTree(rng, 3 + Math.floor(rng() * 40), 5));
			const plan = randomJunkPlan(rng, root);
			const context = `seed ${seed}\nplan ${JSON.stringify(plan)}`;
			const result = computeDocTreePlan(root, plan, { folderId });

			if (result.ok) {
				applied += 1;
				const createdIds = result.created.map((entry) => entry.id);
				expect(verifyDocTreeIntegrity(root, result.root, { createdIds }), context).toEqual(
					[]
				);
				expect([...allIds(result.root)].sort(), context).toEqual(
					[...allIds(root), ...createdIds].sort()
				);
			} else {
				refused += 1;
				expect(result.errors.length, context).toBeGreaterThan(0);
				expect(result.root, context).toBe(root);
				expect(result.created, context).toEqual([]);
				expect(result.moved, context).toEqual([]);
			}
		}
		// The generator must exercise both outcomes, or the test proves nothing.
		expect(applied).toBeGreaterThan(20);
		expect(refused).toBeGreaterThan(20);
	});
});
