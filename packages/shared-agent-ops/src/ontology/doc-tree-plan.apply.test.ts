// packages/shared-agent-ops/src/ontology/doc-tree-plan.apply.test.ts
//
// Several people and agents changing one project's document tree at the same time.
// What a person would notice if this broke: a teammate's move silently disappears after an
// AI rearrange (or the other way round), a rearrange lands on top of something they changed
// without a word, a double click creates folders twice, or undo wipes a teammate's work.
import { describe, expect, it, vi } from 'vitest';
import type { DocTreeNode } from './onto-api';
import { captureDocTreePlanBasis, type DocTreePlan } from './doc-tree-plan';
import { applyDocTreePlan, previewDocTreePlan } from './doc-tree-plan.apply';
import {
	MemoryDocTreeStore,
	allIds,
	expected,
	folderId,
	outline,
	parentMap,
	put,
	randomTree,
	randomValidPlan,
	render,
	seeded,
	take
} from './doc-tree-plan.test-helpers';

const tree = () =>
	outline(`
		start
		marketing
		  launch-emails
		  seo-tracker
		instructors
		  questionnaire
		  portraits-guide
		  dossier-phil
		gear-forms
		work-update
		webinars
	`);

const plan: DocTreePlan = {
	folders: [{ ref: 'how', title: 'How we do things', top_level: true }],
	placements: [
		{ document_id: 'gear-forms', parent_ref: 'how' },
		{ document_id: 'portraits-guide', parent_ref: 'how' },
		{ document_id: 'questionnaire', parent_ref: 'how' }
	]
};

const args = (extra: Partial<Parameters<typeof applyDocTreePlan>[1]> = {}) => ({
	projectId: 'project-1',
	plan,
	folderId,
	actorId: 'actor-dj',
	...extra
});

/** The preview step: what the card shows, and what it was computed against. */
async function preview(store: MemoryDocTreeStore, forPlan: DocTreePlan = plan) {
	const snapshot = await store.load();
	return {
		result: previewDocTreePlan(snapshot, forPlan, folderId),
		basis: captureDocTreePlanBasis(snapshot.root, snapshot.version, forPlan)
	};
}

describe('applyDocTreePlan: nobody else is writing', () => {
	it('saves once, bumps the version by one, and creates the folder with the tree', async () => {
		const store = new MemoryDocTreeStore(tree());
		const outcome = await applyDocTreePlan(store, args());

		expect(outcome.status).toBe('applied');
		expect(store.version).toBe(2);
		expect(store.commits).toBe(1);
		expect(store.live.has('new-how')).toBe(true);
		expect(render(store.root)).toBe(
			expected(`
				start
				marketing
				  launch-emails
				  seo-tracker
				instructors
				  dossier-phil
				work-update
				webinars
				new-how
				  gear-forms
				  portraits-guide
				  questionnaire
			`)
		);
	});

	it('a refused plan saves nothing', async () => {
		const store = new MemoryDocTreeStore(tree());
		const outcome = await applyDocTreePlan(
			store,
			args({
				plan: { placements: [{ document_id: 'marketing', parent_id: 'launch-emails' }] }
			})
		);
		expect(outcome.status).toBe('invalid');
		expect(store.version).toBe(1);
		expect(store.commits).toBe(0);
		expect(render(store.root)).toBe(render(tree()));
	});

	it('a second click on Apply changes nothing and makes no second folder', async () => {
		const store = new MemoryDocTreeStore(tree());
		await applyDocTreePlan(store, args());
		const once = render(store.root);
		const second = await applyDocTreePlan(store, args());

		expect(second.status).toBe('applied');
		expect(second.status === 'applied' && second.changed).toBe(false);
		expect(store.commits).toBe(1); // the repeat wrote nothing
		expect(store.version).toBe(2);
		expect(render(store.root)).toBe(once);
		expect(allIds(store.root).filter((id) => id === 'new-how')).toHaveLength(1);
	});
});

describe('applyDocTreePlan: someone saves between our read and our save', () => {
	it('retries from a fresh read and keeps both changes', async () => {
		const store = new MemoryDocTreeStore(tree());
		// Phil drags a document into Marketing in the instant between our read and our save.
		store.beforeCommit = (_commit, attempt) => {
			if (attempt === 1)
				store.otherWriter((root) => put(root, take(root, 'work-update'), 'marketing'));
		};
		const outcome = await applyDocTreePlan(store, args());

		expect(outcome.status).toBe('applied');
		expect(outcome.status === 'applied' && outcome.attempts).toBe(2);
		expect(store.rejectedCommits).toBe(1);
		const parents = parentMap(store.root);
		expect(parents.get('work-update')).toBe('marketing'); // Phil's move survived
		expect(parents.get('gear-forms')).toBe('new-how'); // ours landed
		expect(parents.get('portraits-guide')).toBe('new-how');
		expect(store.version).toBe(3); // Phil's save, then ours
	});

	it('never saves a tree computed from a stale read', async () => {
		const store = new MemoryDocTreeStore(tree());
		const saved: number[] = [];
		store.beforeCommit = (commit, attempt) => {
			saved.push(commit.expectedVersion);
			if (attempt <= 2)
				store.otherWriter((root) => put(root, { id: `added-${attempt}`, order: 0 }, null));
		};
		const outcome = await applyDocTreePlan(store, args());

		expect(outcome.status).toBe('applied');
		expect(saved).toEqual([1, 2, 3]); // each attempt re-read the then-current version
		expect(allIds(store.root)).toEqual(
			expect.arrayContaining(['added-1', 'added-2', 'new-how'])
		);
	});

	it('gives up cleanly when it keeps losing the race, having saved nothing', async () => {
		const store = new MemoryDocTreeStore(tree());
		store.beforeCommit = () =>
			store.otherWriter((root) => put(root, { id: `n-${store.version}`, order: 0 }, null));
		const outcome = await applyDocTreePlan(store, args({ maxAttempts: 3 }));

		expect(outcome).toEqual({ status: 'busy', attempts: 3 });
		expect(store.commits).toBe(0);
		expect(store.live.has('new-how')).toBe(false);
		expect(allIds(store.root)).not.toContain('new-how');
	});

	it('passes through a real failure instead of retrying it', async () => {
		const store = new MemoryDocTreeStore(tree());
		store.beforeCommit = () => {
			throw new Error('database is down');
		};
		await expect(applyDocTreePlan(store, args())).rejects.toThrow('database is down');
		expect(store.loads).toBe(1);
	});
});

describe('applyDocTreePlan: the tree changed while the preview card was waiting', () => {
	it('applies silently when the changes are unrelated to the plan', async () => {
		const store = new MemoryDocTreeStore(tree());
		const { basis } = await preview(store);
		store.otherWriter((root) => {
			put(root, { id: 'phils-new-doc', order: 0 }, 'marketing');
			put(root, take(root, 'webinars'), 'marketing');
			root.reverse();
		});
		const outcome = await applyDocTreePlan(store, args({ basis }));

		expect(outcome.status).toBe('applied');
		const parents = parentMap(store.root);
		expect(parents.get('phils-new-doc')).toBe('marketing');
		expect(parents.get('webinars')).toBe('marketing');
		expect(parents.get('questionnaire')).toBe('new-how');
	});

	it('stops and reports when a teammate moved a document the plan also moves', async () => {
		const store = new MemoryDocTreeStore(tree());
		const { basis } = await preview(store);
		store.otherWriter((root) => put(root, take(root, 'portraits-guide'), 'marketing'));
		const versionBefore = store.version;
		const outcome = await applyDocTreePlan(store, args({ basis }));

		expect(outcome.status).toBe('conflict');
		if (outcome.status !== 'conflict') return;
		expect(outcome.conflicts.map((c) => [c.code, c.document_id])).toEqual([
			['document_moved', 'portraits-guide']
		]);
		expect(outcome.conflicts[0]?.message).toBe(
			'"Title of portraits-guide" was moved to "Title of marketing" after this plan was drawn up.'
		);
		expect(outcome.preview.ok).toBe(true); // a fresh preview comes back for the card
		expect(store.version).toBe(versionBefore); // nothing saved
		expect(parentMap(store.root).get('portraits-guide')).toBe('marketing');
		expect(store.live.has('new-how')).toBe(false);
	});

	it('applies after the person has seen the conflict and confirmed', async () => {
		const store = new MemoryDocTreeStore(tree());
		const { basis } = await preview(store);
		store.otherWriter((root) => put(root, take(root, 'portraits-guide'), 'marketing'));
		const outcome = await applyDocTreePlan(store, args({ basis, acceptConflicts: true }));

		expect(outcome.status).toBe('applied');
		expect(parentMap(store.root).get('portraits-guide')).toBe('new-how');
	});

	it('a second, newer conflict after the person confirmed the first one stops the save again', async () => {
		const store = new MemoryDocTreeStore(tree());
		const { basis } = await preview(store);
		store.otherWriter((root) => put(root, take(root, 'portraits-guide'), 'marketing'));
		// The person saw exactly one conflict (portraits-guide) and clicked "Apply anyway".
		const sawOnlyPortraits = (conflicts: Array<{ document_id: string }>) =>
			conflicts.map((c) => c.document_id).join() === 'portraits-guide';

		// Before their click lands, someone moves another planned document.
		store.otherWriter((root) => put(root, take(root, 'gear-forms'), 'instructors'));
		const stopped = await applyDocTreePlan(
			store,
			args({ basis, acceptConflicts: sawOnlyPortraits })
		);
		expect(stopped.status).toBe('conflict');
		expect(
			stopped.status === 'conflict' && stopped.conflicts.map((c) => c.document_id)
		).toEqual(['gear-forms', 'portraits-guide']);
		expect(store.commits).toBe(0);
	});

	it('applies when the conflicts are exactly the ones the person confirmed', async () => {
		const store = new MemoryDocTreeStore(tree());
		const { basis } = await preview(store);
		store.otherWriter((root) => put(root, take(root, 'portraits-guide'), 'marketing'));
		const outcome = await applyDocTreePlan(
			store,
			args({ basis, acceptConflicts: (conflicts) => conflicts.length === 1 })
		);
		expect(outcome.status).toBe('applied');
	});

	it('recognizes a lost race thrown by another copy of the error class', async () => {
		// The built package bundles each entry point separately, so the database store throws
		// its own copy of the class. The loop must still retry instead of crashing.
		class CopyFromAnotherBundle extends Error {
			readonly docTreeCode = 'doc_tree_version_conflict';
		}
		const store = new MemoryDocTreeStore(tree());
		const commit = store.commit.bind(store);
		let first = true;
		store.commit = async (input) => {
			if (first) {
				first = false;
				throw new CopyFromAnotherBundle('stale');
			}
			return commit(input);
		};
		const outcome = await applyDocTreePlan(store, args());
		expect(outcome.status).toBe('applied');
		expect(outcome.status === 'applied' && outcome.attempts).toBe(2);
	});

	it('does not call it a conflict when the teammate put the document exactly where the plan wants it', async () => {
		const store = new MemoryDocTreeStore(tree());
		const movePlan: DocTreePlan = {
			placements: [
				{ document_id: 'webinars', parent_id: 'marketing' },
				{ document_id: 'gear-forms', parent_id: 'marketing' }
			]
		};
		const { basis } = await preview(store, movePlan);
		store.otherWriter((root) => put(root, take(root, 'webinars'), 'marketing'));
		const outcome = await applyDocTreePlan(store, args({ plan: movePlan, basis }));

		expect(outcome.status).toBe('applied');
		if (outcome.status !== 'applied') return;
		expect(outcome.result.unchanged).toEqual(['webinars']);
		expect(outcome.result.moved.map((m) => m.document_id)).toEqual(['gear-forms']);
	});

	it('stops when a planned document was archived, and cannot be forced', async () => {
		const store = new MemoryDocTreeStore(tree());
		const { basis } = await preview(store);
		store.live.delete('gear-forms'); // archived: the row is hidden, the stored tree still lists it
		store.version += 1;

		const stopped = await applyDocTreePlan(store, args({ basis }));
		expect(stopped.status).toBe('conflict');
		expect(stopped.status === 'conflict' && stopped.conflicts.map((c) => c.code)).toEqual([
			'document_gone'
		]);

		const forced = await applyDocTreePlan(store, args({ basis, acceptConflicts: true }));
		expect(forced.status).toBe('invalid');
		expect(store.commits).toBe(0);
	});

	it('stops when a folder the plan fills was deleted', async () => {
		const store = new MemoryDocTreeStore(tree());
		const movePlan: DocTreePlan = {
			placements: [{ document_id: 'gear-forms', parent_id: 'instructors' }]
		};
		const { basis } = await preview(store, movePlan);
		store.otherWriter((root) => {
			const gone = take(root, 'instructors');
			for (const child of gone.children ?? []) root.push(child);
		});
		store.live.delete('instructors');
		const outcome = await applyDocTreePlan(store, args({ plan: movePlan, basis }));

		expect(outcome.status).toBe('conflict');
		expect(outcome.status === 'conflict' && outcome.conflicts.map((c) => c.code)).toEqual([
			'parent_gone'
		]);
		expect(parentMap(store.root).get('gear-forms')).toBe(null);
	});
});

describe('undo', () => {
	it('puts the tree back exactly when nothing else happened', async () => {
		const store = new MemoryDocTreeStore(tree());
		const applied = await applyDocTreePlan(store, args());
		if (applied.status !== 'applied') throw new Error('expected applied');
		const undone = await applyDocTreePlan(store, args({ plan: applied.inverse }));

		expect(undone.status).toBe('applied');
		expect(store.root).toEqual(tree());
		expect(store.live.has('new-how')).toBe(false);
		expect(store.version).toBe(3);
	});

	it("keeps a teammate's later work: their new doc, their move, and the folder they used", async () => {
		const store = new MemoryDocTreeStore(tree());
		const applied = await applyDocTreePlan(store, args());
		if (applied.status !== 'applied') throw new Error('expected applied');
		store.otherWriter((root) => {
			put(root, { id: 'phils-sop', order: 0, title: 'Phil SOP' }, 'new-how');
			put(root, take(root, 'work-update'), 'marketing');
		});
		const undone = await applyDocTreePlan(store, args({ plan: applied.inverse }));

		expect(undone.status).toBe('applied');
		const parents = parentMap(store.root);
		expect(parents.get('gear-forms')).toBe(null);
		expect(parents.get('portraits-guide')).toBe('instructors');
		expect(parents.get('questionnaire')).toBe('instructors');
		expect(parents.get('phils-sop')).toBe('new-how'); // not orphaned, not deleted
		expect(parents.get('work-update')).toBe('marketing');
		expect(store.live.has('new-how')).toBe(true);
		expect(undone.status === 'applied' && undone.result.warnings.map((w) => w.code)).toEqual([
			'removal_skipped'
		]);
	});
});

describe('the integrity alarm stops a bad save', () => {
	it('does not save, and reports, when the computed tree would lose a document', async () => {
		vi.resetModules();
		vi.doMock('./doc-tree-plan', async (original) => {
			const real = await original<typeof import('./doc-tree-plan')>();
			return {
				...real,
				// A deliberately broken engine: it "forgets" one document.
				computeDocTreePlan: (...input: Parameters<typeof real.computeDocTreePlan>) => {
					const result = real.computeDocTreePlan(...input);
					const strip = (nodes: DocTreeNode[]): DocTreeNode[] =>
						nodes
							.filter((node) => node.id !== 'dossier-phil')
							.map((node) =>
								node.children ? { ...node, children: strip(node.children) } : node
							);
					return { ...result, root: strip(result.root) };
				}
			};
		});
		const { applyDocTreePlan: applyWithBrokenEngine } = await import('./doc-tree-plan.apply');
		const store = new MemoryDocTreeStore(tree());
		const reported = vi.fn();
		const outcome = await applyWithBrokenEngine(
			store,
			args({ onIntegrityViolation: reported })
		);
		vi.doUnmock('./doc-tree-plan');
		vi.resetModules();

		expect(outcome.status).toBe('integrity_violation');
		expect(
			outcome.status === 'integrity_violation' &&
				outcome.violations.map((v) => [v.code, v.document_id])
		).toContainEqual(['document_lost', 'dossier-phil']);
		expect(reported).toHaveBeenCalledTimes(1);
		expect(store.commits).toBe(0);
		expect(allIds(store.root)).toContain('dossier-phil');
	});
});

describe('many writers at once, random interleavings', () => {
	const WRITERS = 6;
	const ROUNDS = 120;

	it(`loses no document and no accepted change across ${ROUNDS} seeds`, async () => {
		for (let seed = 1; seed <= ROUNDS; seed += 1) {
			const rng = seeded(seed * 104729);
			const store = new MemoryDocTreeStore(randomTree(rng, 20 + Math.floor(rng() * 30), 4));
			const original = allIds(store.root);
			// Each writer reads the SAME starting tree and draws up a plan against it, like six
			// agents and people all looking at the project at once.
			const starting = await store.load();
			const plans = Array.from({ length: WRITERS }, (_, w) =>
				randomValidPlan(rng, starting.root, `w${w}f`)
			);
			const queue = plans.map((_, w) => w);
			/** document id -> where the most recent accepted save put it */
			const lastWord = new Map<string, string | null>();
			const createdByAll: string[] = [];
			let nested = false;

			const runWriter = async (w: number) => {
				const outcome = await applyDocTreePlan(store, {
					projectId: 'p',
					plan: plans[w] as DocTreePlan,
					folderId,
					actorId: `writer-${w}`,
					maxAttempts: 50
				});
				if (outcome.status === 'applied') {
					for (const move of outcome.result.moved)
						lastWord.set(move.document_id, move.to.parent_id);
					createdByAll.push(...outcome.result.created.map((entry) => entry.id));
				}
				return outcome.status;
			};

			// While one writer is between its read and its save, another writer sometimes runs
			// start to finish. That is the interleaving that causes lost updates in naive code.
			store.beforeCommit = async () => {
				if (nested || queue.length === 0 || rng() < 0.5) return;
				nested = true;
				await runWriter(queue.splice(Math.floor(rng() * queue.length), 1)[0] as number);
				nested = false;
			};

			const statuses: string[] = [];
			while (queue.length > 0) statuses.push(await runWriter(queue.shift() as number));
			store.beforeCommit = null;

			const context = `seed ${seed} statuses ${statuses.join(',')}`;
			const finalIds = allIds(store.root);
			// No document lost, none doubled, only planned folders added.
			expect(new Set(finalIds).size, context).toBe(finalIds.length);
			expect([...finalIds].sort(), context).toEqual([...original, ...createdByAll].sort());
			// Every accepted move is still in effect unless a LATER accepted save moved the same
			// document again. Nothing was overwritten by a save that had not seen it.
			const parents = parentMap(store.root);
			for (const [id, parent] of lastWord)
				expect(parents.get(id), `${context} doc ${id}`).toBe(parent);
			// The version counts exactly the accepted saves.
			expect(store.version, context).toBe(1 + store.commits);
		}
	});

	it('really does exercise the race (some saves are rejected and retried)', async () => {
		let rejected = 0;
		for (let seed = 1; seed <= 20; seed += 1) {
			const rng = seeded(seed * 31);
			const store = new MemoryDocTreeStore(randomTree(rng, 25, 4));
			const starting = await store.load();
			const mine = randomValidPlan(rng, starting.root, 'a');
			const theirs = randomValidPlan(rng, starting.root, 'b');
			let done = false;
			store.beforeCommit = async () => {
				if (done) return;
				done = true;
				await applyDocTreePlan(store, { projectId: 'p', plan: theirs, folderId });
			};
			await applyDocTreePlan(store, { projectId: 'p', plan: mine, folderId });
			rejected += store.rejectedCommits;
		}
		expect(rejected).toBeGreaterThan(10);
	});
});

describe('the lost-update bug this design prevents', () => {
	it('a whole-tree hand-back overwrites a teammate; an intent plan does not', async () => {
		// The naive design: the AI reads the tree, edits it, and hands the whole thing back.
		const naive = new MemoryDocTreeStore(tree());
		const aiCopy = (await naive.load()).root;
		put(aiCopy, take(aiCopy, 'gear-forms'), 'marketing'); // the AI's edit, on its copy
		naive.otherWriter((root) => put(root, take(root, 'work-update'), 'instructors')); // Phil, meanwhile
		naive.root = aiCopy; // last writer wins
		expect(parentMap(naive.root).get('work-update')).toBe(null); // Phil's move is gone

		// This design: the AI sends the change; it is replayed on the tree as it is now.
		const safe = new MemoryDocTreeStore(tree());
		await safe.load();
		safe.otherWriter((root) => put(root, take(root, 'work-update'), 'instructors'));
		await applyDocTreePlan(
			safe,
			args({ plan: { placements: [{ document_id: 'gear-forms', parent_id: 'marketing' }] } })
		);
		expect(parentMap(safe.root).get('work-update')).toBe('instructors'); // Phil's move kept
		expect(parentMap(safe.root).get('gear-forms')).toBe('marketing'); // the AI's move applied
	});
});
