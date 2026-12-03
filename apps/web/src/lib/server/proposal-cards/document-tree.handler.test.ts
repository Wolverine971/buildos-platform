// apps/web/src/lib/server/proposal-cards/document-tree.handler.test.ts
//
// The rearrange card's click, "Check again" and Undo, run through the real card service and
// the real plan engine over an in-memory tree with a real version check.
//
// What these catch: a teammate's change being overwritten by a click, a click that saves
// something the person never saw, a document lost or duplicated, a read-only member changing
// the tree, Undo yanking back a document someone moved afterwards or deleting a folder that
// is in use, and a double click saving twice.
import { describe, expect, it, vi } from 'vitest';
import {
	buildDocumentTreeCardView,
	documentTreeDigest,
	documentTreeFolderId,
	parseDocumentTreePayload,
	type DocumentTreeProposalPayloadV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import {
	captureDocTreePlanBasis,
	type DocTreePlan
} from '@buildos/shared-agent-ops/ontology/doc-tree-plan';
import {
	previewDocTreePlan,
	type DocTreeCommit,
	type DocTreePlanStore,
	type DocTreeSnapshot
} from '@buildos/shared-agent-ops/ontology/doc-tree-plan.apply';
import type { DocTreeNode } from '@buildos/shared-agent-ops/ontology/onto-api';
import {
	previewProposalCard,
	resolveProposalCard,
	undoProposalCard,
	type ProposalCardDeps
} from './proposal-card.service';
import { IDS, NOW, cardRow, fakeDb, id, turnRow } from './proposal-card.test-helpers';

const PROJECT = id(50);
const SHARED = id(100);
const MARKETING = id(101);
const EMAILS = id(102);
const INSTRUCTORS = id(104);
const PORTRAITS = id(105);
const GEAR = id(106);
const CHECKLIST = id(107);
const SCHEDULE = id(108);
const NEW_DOC = id(120);
const HOW = documentTreeFolderId(IDS.CARD, 'how');

const TITLES: Record<string, string> = {
	[SHARED]: 'Shared with sub-projects',
	[MARKETING]: 'Marketing',
	[EMAILS]: 'Launch emails',
	[INSTRUCTORS]: 'Instructors',
	[PORTRAITS]: 'Portraits guide',
	[GEAR]: 'Gear order forms',
	[CHECKLIST]: 'Shoot day checklist',
	[SCHEDULE]: 'Class schedule',
	[NEW_DOC]: 'Brand new notes'
};

const node = (docId: string, children: DocTreeNode[] = []): DocTreeNode =>
	({
		id: docId,
		order: 0,
		title: TITLES[docId],
		...(children.length ? { children } : {})
	}) as DocTreeNode;
const renumber = (nodes: DocTreeNode[]) => {
	nodes.forEach((entry, index) => {
		entry.order = index;
		renumber(entry.children ?? []);
	});
	return nodes;
};
const startTree = () =>
	renumber([
		node(SHARED),
		node(MARKETING, [node(EMAILS)]),
		node(INSTRUCTORS, [node(PORTRAITS)]),
		node(GEAR),
		node(CHECKLIST),
		node(SCHEDULE)
	]);

/** An in-memory tree with the same rules as the database: versioned, all-or-nothing saves. */
class MemoryTree implements DocTreePlanStore {
	version = 7;
	root = startTree();
	gone = new Set<string>();
	commits: DocTreeCommit[] = [];
	loads = 0;
	writable = true;
	/** Runs before the n-th load, to play a teammate acting at an exact moment. */
	beforeLoad: Record<number, () => void> = {};
	folders = new Map<string, { content: string; origin: string; deleted: boolean }>();

	async load(): Promise<DocTreeSnapshot> {
		this.loads += 1;
		this.beforeLoad[this.loads]?.();
		const live = new Set<string>();
		const titles = new Map<string, string>(Object.entries(TITLES));
		const walk = (nodes: DocTreeNode[]) => {
			for (const entry of nodes) {
				if (!this.gone.has(entry.id)) live.add(entry.id);
				if (entry.title) titles.set(entry.id, String(entry.title));
				walk(entry.children ?? []);
			}
		};
		walk(this.root);
		return {
			version: this.version,
			root: JSON.parse(JSON.stringify(this.root)),
			liveDocumentIds: live,
			pinnedDocumentIds: new Set([SHARED]),
			sharedFolderId: SHARED,
			titles
		};
	}

	async commit(commit: DocTreeCommit): Promise<{ version: number }> {
		if (!this.writable)
			throw Object.assign(new Error('denied'), { docTreeCode: 'doc_tree_write_access' });
		if (commit.expectedVersion !== this.version)
			throw Object.assign(new Error('stale'), { docTreeCode: 'doc_tree_version_conflict' });
		for (const folder of commit.createFolders)
			this.folders.set(folder.id, { content: '', origin: 'doc_tree_plan', deleted: false });
		for (const folderId of commit.removeFolderIds) this.folders.get(folderId)!.deleted = true;
		this.root = JSON.parse(JSON.stringify(commit.nextRoot));
		this.version += 1;
		this.commits.push(commit);
		return { version: this.version };
	}

	/** A teammate (or another agent) changes the tree directly. */
	teammate(change: (root: DocTreeNode[]) => void) {
		change(this.root);
		renumber(this.root);
		this.version += 1;
	}

	take(docId: string): DocTreeNode {
		const from = (nodes: DocTreeNode[]): DocTreeNode | null => {
			const at = nodes.findIndex((entry) => entry.id === docId);
			if (at >= 0) return nodes.splice(at, 1)[0]!;
			for (const entry of nodes) {
				const found = from(entry.children ?? []);
				if (found) return found;
			}
			return null;
		};
		const found = from(this.root);
		if (!found) throw new Error(`no ${docId}`);
		return found;
	}

	put(entry: DocTreeNode, parentId: string | null) {
		if (parentId === null) return void this.root.push(entry);
		const find = (nodes: DocTreeNode[]): DocTreeNode | null => {
			for (const candidate of nodes) {
				if (candidate.id === parentId) return candidate;
				const found = find(candidate.children ?? []);
				if (found) return found;
			}
			return null;
		};
		const parent = find(this.root)!;
		(parent.children ??= []).push(entry);
	}

	parents(): Record<string, string | null> {
		const map: Record<string, string | null> = {};
		const walk = (nodes: DocTreeNode[], parent: string | null) => {
			for (const entry of nodes) {
				map[entry.id] = parent;
				walk(entry.children ?? [], entry.id);
			}
		};
		walk(this.root, null);
		return map;
	}

	ids(): string[] {
		return Object.keys(this.parents()).sort();
	}
}

const PLAN: DocTreePlan = {
	folders: [{ ref: 'how', title: 'How we do things', top_level: true }],
	placements: [
		{ document_id: GEAR, parent_ref: 'how' },
		{ document_id: CHECKLIST, parent_ref: 'how' },
		{ document_id: PORTRAITS, parent_ref: 'how' }
	]
};

async function fixture(plan: DocTreePlan = PLAN) {
	const tree = new MemoryTree();
	// The card as the chat tool built it, against the tree at that time.
	const snapshot = await tree.load();
	tree.loads = 0;
	const result = previewDocTreePlan(snapshot, plan, (ref) => documentTreeFolderId(IDS.CARD, ref));
	const payload: DocumentTreeProposalPayloadV1 = {
		version: 1,
		project: { id: PROJECT, name: 'Photo School' },
		plan,
		basis: captureDocTreePlanBasis(snapshot.root, snapshot.version, plan),
		view: buildDocumentTreeCardView({
			currentRoot: snapshot.root,
			result,
			conflicts: [],
			titles: snapshot.titles
		}),
		note: null
	};
	const admin = fakeDb({
		chat_tool_executions: [
			cardRow({
				kind: 'document_tree',
				toolName: 'propose_document_tree',
				payload,
				arguments: { project_id: PROJECT, ...plan }
			})
		],
		chat_turn_runs: [turnRow()],
		chat_turn_effects: []
	});
	const reportDocTreeIntegrity = vi.fn();
	const deps: Partial<ProposalCardDeps> = {
		docTreePlanStore: () => tree,
		docTreeRemovableFolderIds: async (_client, _projectId, folderIds) =>
			new Set(
				folderIds.filter((folderId) => {
					const folder = tree.folders.get(folderId);
					return (
						folder &&
						!folder.deleted &&
						folder.content === '' &&
						folder.origin === 'doc_tree_plan'
					);
				})
			),
		reportDocTreeIntegrity,
		sleep: vi.fn(async () => {}),
		now: () => NOW
	};
	const base = {
		cardId: IDS.CARD,
		sessionId: IDS.SESSION,
		userId: IDS.USER,
		userClient: fakeDb({}).client,
		admin: admin.client,
		deps
	};
	return {
		tree,
		payload,
		base,
		seen: documentTreeDigest(PROJECT, plan, payload.view),
		reportDocTreeIntegrity,
		effects: () => admin.tables.chat_turn_effects!,
		apply: (seenDigest: string, choice = 'apply') =>
			resolveProposalCard({ ...base, choice, seenDigest }),
		check: () => previewProposalCard({ ...base, phase: 'decide' }),
		undo: () => undoProposalCard({ ...base })
	};
}

const expectNothingLost = (tree: MemoryTree, extra: string[] = []) =>
	expect(tree.ids()).toEqual(
		[...Object.keys(TITLES).filter((docId) => docId !== NEW_DOC), ...extra].sort()
	);

describe('Rearrange card: Apply', () => {
	it('creates the folder and moves the documents in one save', async () => {
		const f = await fixture();
		const result = await f.apply(f.seen);

		expect(result).toMatchObject({
			ok: true,
			resolution: {
				outcome: 'applied',
				receipt: { mode: 'all', moved: 3, skipped: 0, created_folder_ids: [HOW] }
			}
		});
		expect(f.tree.commits).toHaveLength(1);
		expect(f.tree.parents()).toMatchObject({
			[HOW]: null,
			[GEAR]: HOW,
			[CHECKLIST]: HOW,
			[PORTRAITS]: HOW,
			[EMAILS]: MARKETING
		});
		expectNothingLost(f.tree, [HOW]);
		expect(result.ok && result.description.text).toBe(
			'Rearranged 3 documents into 1 new folder.'
		);
	});

	it('keeps what a teammate did elsewhere while the card waited, without asking again', async () => {
		const f = await fixture();
		// Meanwhile: a new document appears and an unrelated one moves.
		f.tree.teammate(() => {
			f.tree.put(node(NEW_DOC), MARKETING);
			f.tree.put(f.tree.take(SCHEDULE), INSTRUCTORS);
		});

		const result = await f.apply(f.seen);

		expect(result).toMatchObject({ ok: true, resolution: { outcome: 'applied' } });
		expect(f.tree.parents()).toMatchObject({
			[NEW_DOC]: MARKETING,
			[SCHEDULE]: INSTRUCTORS,
			[GEAR]: HOW,
			[PORTRAITS]: HOW
		});
		expectNothingLost(f.tree, [HOW, NEW_DOC]);
	});

	it('stops and shows what changed when a teammate moved a document this plan also moves', async () => {
		const f = await fixture();
		f.tree.teammate(() => f.tree.put(f.tree.take(PORTRAITS), MARKETING));

		const result = await f.apply(f.seen);

		expect(result).toMatchObject({ ok: false, status: 409, code: 'PREVIEW_CHANGED' });
		expect(f.tree.commits).toHaveLength(0);
		expect(f.effects()).toHaveLength(0); // the card is still usable
		const fresh = parseDocumentTreePayload((result as any).details.view)!;
		expect(fresh.view.conflicts).toEqual([
			{
				code: 'document_moved',
				document_id: PORTRAITS,
				message: '"Portraits guide" was moved to "Marketing" after this plan was drawn up.'
			}
		]);
		expect(fresh.view.rest).toEqual({ folders: 1, moves: 2 });
		expect((result as any).details.digest).not.toBe(f.seen);
	});

	it('"Apply the rest" leaves that document where the teammate put it', async () => {
		const f = await fixture();
		f.tree.teammate(() => f.tree.put(f.tree.take(PORTRAITS), MARKETING));
		const changed = (await f.apply(f.seen)) as any;

		const result = await f.apply(changed.details.digest, 'apply_rest');

		expect(result).toMatchObject({
			ok: true,
			resolution: { outcome: 'applied', receipt: { mode: 'rest', moved: 2, skipped: 1 } }
		});
		expect(f.tree.parents()).toMatchObject({
			[PORTRAITS]: MARKETING,
			[GEAR]: HOW,
			[CHECKLIST]: HOW
		});
		expect(result.ok && result.description.text).toBe(
			'Rearranged 2 documents into 1 new folder. 1 document a teammate had moved or removed was left alone.'
		);
	});

	it('"Apply" again, after seeing the conflict, moves everything as planned', async () => {
		const f = await fixture();
		f.tree.teammate(() => f.tree.put(f.tree.take(PORTRAITS), MARKETING));
		const changed = (await f.apply(f.seen)) as any;

		const result = await f.apply(changed.details.digest, 'apply');

		expect(result).toMatchObject({ ok: true, resolution: { receipt: { moved: 3 } } });
		expect(f.tree.parents()[PORTRAITS]).toBe(HOW);
	});

	it('a second teammate change after the person confirmed the first stops the save again', async () => {
		const f = await fixture();
		f.tree.teammate(() => f.tree.put(f.tree.take(PORTRAITS), MARKETING));
		const changed = (await f.apply(f.seen)) as any;
		// The click reads once to check what the person saw, then once more to save. Between
		// those two reads someone moves another planned document.
		const nextLoad = f.tree.loads + 2;
		f.tree.beforeLoad[nextLoad] = () =>
			f.tree.teammate(() => f.tree.put(f.tree.take(GEAR), INSTRUCTORS));

		const result = await f.apply(changed.details.digest, 'apply');

		expect(result).toMatchObject({ ok: false, code: 'PREVIEW_CHANGED' });
		expect(f.tree.commits).toHaveLength(0);
		const fresh = parseDocumentTreePayload((result as any).details.view)!;
		expect(fresh.view.conflicts.map((c) => c.document_id).sort()).toEqual(
			[PORTRAITS, GEAR].sort()
		);
		// The card can still be used with the new view.
		const retry = await f.apply((result as any).details.digest, 'apply_rest');
		expect(retry).toMatchObject({
			ok: true,
			resolution: { receipt: { moved: 1, skipped: 2 } }
		});
		expect(f.tree.parents()).toMatchObject({
			[GEAR]: INSTRUCTORS,
			[PORTRAITS]: MARKETING,
			[CHECKLIST]: HOW
		});
	});

	it('a document deleted meanwhile cannot be "applied anyway", only left out', async () => {
		const f = await fixture();
		f.tree.teammate(() => f.tree.gone.add(GEAR));
		const changed = (await f.apply(f.seen)) as any;
		const fresh = parseDocumentTreePayload(changed.details.view)!;
		expect(fresh.view.conflicts[0]).toMatchObject({ code: 'document_gone', document_id: GEAR });
		expect(fresh.view.errors.length).toBeGreaterThan(0);

		const blocked = await f.apply(changed.details.digest, 'apply');
		expect(blocked).toMatchObject({ ok: false, code: 'MOVE_BLOCKED' });
		expect(f.tree.commits).toHaveLength(0);

		const rest = await f.apply(changed.details.digest, 'apply_rest');
		expect(rest).toMatchObject({ ok: true, resolution: { receipt: { moved: 2, skipped: 1 } } });
	});

	it('wins a save race by reading again, not by overwriting', async () => {
		const f = await fixture();
		// Another writer saves between this click's read and its save.
		const commit = f.tree.commit.bind(f.tree);
		let raced = false;
		f.tree.commit = async (input) => {
			if (!raced) {
				raced = true;
				f.tree.teammate(() => f.tree.put(node(NEW_DOC), null));
			}
			return commit(input);
		};

		const result = await f.apply(f.seen);

		expect(result).toMatchObject({ ok: true, resolution: { outcome: 'applied' } });
		expect(f.tree.parents()).toMatchObject({ [NEW_DOC]: null, [GEAR]: HOW });
		expectNothingLost(f.tree, [HOW, NEW_DOC]);
	});

	it('a double click saves once', async () => {
		const f = await fixture();
		const [first, second] = await Promise.all([f.apply(f.seen), f.apply(f.seen)]);
		expect(f.tree.commits).toHaveLength(1);
		expect([first, second].filter((r) => r.ok)).not.toHaveLength(0);
		const again = await f.apply(f.seen);
		expect(again).toMatchObject({ ok: true, alreadyResolved: true });
		expect(f.tree.commits).toHaveLength(1);
	});

	it('a member without edit access changes nothing and the card stays open', async () => {
		const f = await fixture();
		f.tree.writable = false;
		const result = await f.apply(f.seen);
		expect(result).toMatchObject({ ok: false, status: 403, code: 'ACCESS_REQUIRED' });
		expect(f.tree.commits).toHaveLength(0);
		expect(
			f.effects().filter((row) => ['succeeded', 'uncertain'].includes(row.state))
		).toHaveLength(0);
	});

	it('settles as not applied when the plan no longer fits and there is nothing to leave out', async () => {
		const f = await fixture({
			placements: [
				{ document_id: MARKETING, parent_id: INSTRUCTORS },
				{ document_id: GEAR, parent_id: INSTRUCTORS }
			]
		});
		// Someone puts Instructors inside Marketing: the plan would now create a loop.
		f.tree.teammate(() => f.tree.put(f.tree.take(INSTRUCTORS), MARKETING));
		const changed = (await f.apply(f.seen)) as any;
		expect(changed).toMatchObject({ ok: false, code: 'PREVIEW_CHANGED' });

		const result = await f.apply(changed.details.digest, 'apply');
		expect(result).toMatchObject({
			ok: true,
			resolution: { outcome: 'stale', reason_code: 'plan_no_longer_fits' }
		});
		expect(f.tree.commits).toHaveLength(0);
	});

	it('Not now changes nothing', async () => {
		const f = await fixture();
		const result = await resolveProposalCard({ ...f.base, choice: 'cancel' });
		expect(result).toMatchObject({ ok: true, resolution: { outcome: 'cancelled' } });
		expect(f.tree.loads).toBe(0);
		expect(f.tree.commits).toHaveLength(0);
	});

	it('refuses a click that does not say what the person saw', async () => {
		const f = await fixture();
		const result = await resolveProposalCard({ ...f.base, choice: 'apply' });
		expect(result).toMatchObject({ ok: false, status: 400, code: 'SEEN_DIGEST_REQUIRED' });
	});
});

describe('Rearrange card: Check again', () => {
	it('reports no change when only unrelated documents moved', async () => {
		const f = await fixture();
		f.tree.teammate(() => f.tree.put(f.tree.take(SCHEDULE), MARKETING));
		const view = await f.check();
		expect(view).toMatchObject({ ok: true, digest: f.seen });
	});

	it('shows a conflict and what the rest would do', async () => {
		const f = await fixture();
		f.tree.teammate(() => f.tree.put(f.tree.take(CHECKLIST), MARKETING));
		const view = (await f.check()) as any;
		expect(view.ok).toBe(true);
		expect(view.digest).not.toBe(f.seen);
		const fresh = parseDocumentTreePayload(view.view)!;
		expect(fresh.view.conflicts.map((c) => c.document_id)).toEqual([CHECKLIST]);
		expect(fresh.view.rest).toEqual({ folders: 1, moves: 2 });
	});
});

describe('Rearrange card: Undo', () => {
	it('puts every document back in its old place and removes the empty new folder', async () => {
		const f = await fixture();
		const before = f.tree.parents();
		await f.apply(f.seen);

		const result = await f.undo();

		expect(result).toMatchObject({
			ok: true,
			undo: {
				outcome: 'undone',
				receipt: { restored: 3, removed_folder_ids: [HOW], kept_folder_ids: [], skipped: 0 }
			}
		});
		expect(f.tree.parents()).toEqual(before);
		expect(JSON.stringify(f.tree.root)).toBe(JSON.stringify(startTree())); // same order too
		expect(f.tree.folders.get(HOW)!.deleted).toBe(true);
	});

	it('leaves a document where a teammate moved it after the click', async () => {
		const f = await fixture();
		await f.apply(f.seen);
		f.tree.teammate(() => f.tree.put(f.tree.take(GEAR), MARKETING));

		const result = await f.undo();

		expect(result).toMatchObject({
			ok: true,
			undo: {
				outcome: 'undone',
				receipt: { restored: 2, skipped: 1, removed_folder_ids: [HOW] }
			}
		});
		expect(f.tree.parents()).toMatchObject({
			[GEAR]: MARKETING,
			[CHECKLIST]: null,
			[PORTRAITS]: INSTRUCTORS
		});
		expectNothingLost(f.tree);
	});

	it('keeps the new folder when someone has put another document in it', async () => {
		const f = await fixture();
		await f.apply(f.seen);
		f.tree.teammate(() => f.tree.put(node(NEW_DOC), HOW));

		const result = await f.undo();

		expect(result).toMatchObject({
			ok: true,
			undo: { receipt: { restored: 3, removed_folder_ids: [], kept_folder_ids: [HOW] } }
		});
		expect(f.tree.parents()).toMatchObject({ [HOW]: null, [NEW_DOC]: HOW, [GEAR]: null });
		expect(f.tree.folders.get(HOW)!.deleted).toBe(false);
	});

	it('keeps the new folder when someone has written in it', async () => {
		const f = await fixture();
		await f.apply(f.seen);
		f.tree.folders.get(HOW)!.content = 'Notes about how we do things';

		const result = await f.undo();

		expect(result).toMatchObject({
			ok: true,
			undo: { receipt: { restored: 3, removed_folder_ids: [], kept_folder_ids: [HOW] } }
		});
		expect(f.tree.parents()[HOW]).toBe(null);
		expect(f.tree.folders.get(HOW)!.deleted).toBe(false);
	});

	it('says so when everything was already moved again and there is nothing to put back', async () => {
		const f = await fixture();
		await f.apply(f.seen);
		f.tree.teammate(() => {
			for (const docId of [GEAR, CHECKLIST, PORTRAITS])
				f.tree.put(f.tree.take(docId), MARKETING);
			f.tree.put(node(NEW_DOC), HOW);
		});
		const commits = f.tree.commits.length;

		const result = await f.undo();

		expect(result).toMatchObject({ ok: true, undo: { outcome: 'stale' } });
		expect(f.tree.commits).toHaveLength(commits);
	});

	it('undoes only once', async () => {
		const f = await fixture();
		await f.apply(f.seen);
		await f.undo();
		const commits = f.tree.commits.length;
		const again = await f.undo();
		expect(again).toMatchObject({ ok: true, alreadyUndone: true });
		expect(f.tree.commits).toHaveLength(commits);
	});
});

describe('Rearrange card: the integrity alarm', () => {
	it('saves nothing and raises the alarm when a computed tree fails its safety check', async () => {
		vi.resetModules();
		vi.doMock('@buildos/shared-agent-ops/ontology/doc-tree-plan.apply', async (original) => {
			const real = (await original()) as Record<string, any>;
			return {
				...real,
				applyDocTreePlan: async (_store: unknown, args: any) => {
					const violations = [
						{
							code: 'document_lost',
							document_id: GEAR,
							message: 'Gear order forms is missing.'
						}
					];
					args.onIntegrityViolation?.(violations, {});
					return { status: 'integrity_violation', violations, version: 7 };
				}
			};
		});
		const service = await import('./proposal-card.service');
		const f = await fixture();

		const result = await service.resolveProposalCard({
			...f.base,
			choice: 'apply',
			seenDigest: f.seen
		});

		expect(result).toMatchObject({
			ok: true,
			resolution: { outcome: 'stale', reason_code: 'integrity_check_failed' }
		});
		expect(result.ok && result.description.text).toBe(
			'BuildOS stopped this because the result did not check out. Nothing changed.'
		);
		expect(f.tree.commits).toHaveLength(0);
		expect(f.reportDocTreeIntegrity).toHaveBeenCalledWith(
			expect.objectContaining({
				phase: 'apply',
				projectId: PROJECT,
				cardId: IDS.CARD,
				violations: [expect.objectContaining({ code: 'document_lost' })]
			})
		);
		vi.doUnmock('@buildos/shared-agent-ops/ontology/doc-tree-plan.apply');
		vi.resetModules();
	});
});
