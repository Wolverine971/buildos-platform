// apps/web/src/lib/components/knowledge/tidy-plan.test.ts
import { describe, expect, it } from 'vitest';
import { TIDY_APPLY_LIMITS, type TidyProposal } from '@buildos/shared-agent-ops/knowledge';
import {
	editTidyRename,
	fileTidyMergeEntryInstead,
	formatTidyCost,
	initialTidySelection,
	pickTidyMergeName,
	setTidyUnsure,
	tidyApplyInput,
	tidyChangeCount,
	tidyCountsHint,
	tidyDoneLine,
	tidyMergeName,
	tidyNameOptions,
	tidyPlan,
	tidyTree,
	fileTidyHideInstead,
	toggleTidyFile,
	toggleTidyHide,
	toggleTidyMergeEntry,
	toggleTidyMergeGroup,
	toggleTidyRename
} from './tidy-plan';

const ref = (id: string, name: string, records = 0, people = 0) => ({ id, name, records, people });

/**
 * The Marine Corps family: the entry has three doubles, one of its parts ("7th Marines") has a
 * double of its own, two filings sit one level deeper, and there is one of everything else.
 */
function proposal(): TidyProposal {
	return {
		entity: ref('mc', 'Marine Corps', 12, 0),
		looked_at: 63,
		merges: [
			{
				keep: ref('mc', 'Marine Corps', 12, 0),
				entries: [
					{ ...ref('usmc-full', 'United States Marine Corps', 20, 8), why: 'full name' },
					{ ...ref('usmc', 'USMC', 5, 3), why: 'abbreviation of the same' },
					{ ...ref('us-mc', 'US Marine Corps', 1, 0), why: null }
				],
				suggested_name: 'United States Marine Corps'
			},
			{
				keep: ref('m7', '7th Marines', 4, 1),
				entries: [{ ...ref('m7b', '7TH MARINES', 1, 0), why: 'same regiment in capitals' }],
				suggested_name: '7th Marines'
			}
		],
		file: [
			{
				...ref('marsoc', 'MARSOC', 2, 0),
				parent_id: 'mc',
				parent_name: 'Marine Corps',
				context: 'held a first sergeant leadership post at MARSOC',
				why: 'special operations command'
			},
			{
				...ref('m7', '7th Marines', 4, 1),
				parent_id: 'mc',
				parent_name: 'Marine Corps',
				context: null,
				why: 'infantry regiment'
			},
			{
				...ref('sta', '7th Marines STA Platoon', 1, 0),
				parent_id: 'm7',
				parent_name: '7th Marines',
				context: '1st Battalion, 7th Marines STA Platoon',
				why: 'platoon of the regiment'
			},
			{
				...ref('soi', 'SOI', 1, 0),
				parent_id: 'mc',
				parent_name: 'Marine Corps',
				context: 'SOI instructor orders',
				why: 'training school'
			},
			{
				...ref('brc', 'BRC', 1, 0),
				parent_id: 'recon',
				parent_name: 'Recon',
				context: null,
				why: 'course run by Recon'
			}
		],
		already_filed: 4,
		rename: [
			{ id: 'soi', name: 'SOI', new_name: 'School of Infantry (SOI)' },
			{ id: 'marsoc', name: 'MARSOC', new_name: 'Marine Forces Special Operations Command' }
		],
		hide: [
			{
				...ref('bn', 'Battalion', 1, 0),
				context: 'his written bios say Battalion',
				why: 'a common word'
			}
		],
		unsure: [
			{ ...ref('contract', 'Usmc Contract', 0, 1), context: null },
			{ ...ref('committee', '3/5 Support Committee', 0, 1), context: 'From a contact.' }
		],
		left_alone: 40,
		left_alone_sample: ['Vercel', 'Reddit', 'Uber', 'Google']
	};
}

describe('defaults', () => {
	it('ticks merges and filings, and leaves names, hides and unsure rows alone', () => {
		const selection = initialTidySelection(proposal());
		expect(selection.merges.mc).toEqual({
			name: 'United States Marine Corps',
			entries: { 'usmc-full': 'merge', usmc: 'merge', 'us-mc': 'merge' }
		});
		expect(selection.merges.m7).toEqual({ name: '7th Marines', entries: { m7b: 'merge' } });
		expect(selection.file).toEqual({ marsoc: true, m7: true, sta: true, soi: true, brc: true });
		expect(selection.rename).toEqual({
			soi: { on: false, text: 'School of Infantry (SOI)' },
			marsoc: { on: false, text: 'Marine Forces Special Operations Command' }
		});
		expect(selection.hide).toEqual({ bn: false });
		expect(selection.unsure).toEqual({ contract: 'leave', committee: 'leave' });
	});

	it('counts each merged entry, each filing, and the new name of a merged card', () => {
		const p = proposal();
		// 3 merged + the new name, 1 merged (keeps its name), 5 filings.
		expect(tidyChangeCount(p, initialTidySelection(p))).toBe(10);
	});

	it('builds the batch for the defaults', () => {
		const p = proposal();
		expect(tidyApplyInput(p, initialTidySelection(p))).toEqual({
			entity_id: 'mc',
			merges: [
				{
					keep_id: 'mc',
					ids: ['usmc-full', 'usmc', 'us-mc'],
					name: 'United States Marine Corps'
				},
				{ keep_id: 'm7', ids: ['m7b'], name: null }
			],
			file: [
				{ id: 'marsoc', parent_id: 'mc' },
				{ id: 'm7', parent_id: 'mc' },
				{ id: 'sta', parent_id: 'm7' },
				{ id: 'soi', parent_id: 'mc' },
				{ id: 'brc', parent_id: 'recon' }
			],
			rename: [],
			hide: []
		});
	});

	it('has nothing to send for an empty proposal', () => {
		const p: TidyProposal = {
			...proposal(),
			merges: [],
			file: [],
			rename: [],
			hide: [],
			unsure: []
		};
		const plan = tidyPlan(p, initialTidySelection(p));
		expect(plan).toMatchObject({ count: 0, sending: 0, held: 0 });
		expect(plan.input).toEqual({ entity_id: 'mc', merges: [], file: [], rename: [], hide: [] });
	});
});

describe('merge operations', () => {
	it('unticks one entry and ticks it again', () => {
		const p = proposal();
		let selection = toggleTidyMergeEntry(initialTidySelection(p), 'mc', 'usmc');
		expect(tidyApplyInput(p, selection).merges[0]!.ids).toEqual(['usmc-full', 'us-mc']);
		expect(tidyChangeCount(p, selection)).toBe(9);
		selection = toggleTidyMergeEntry(selection, 'mc', 'usmc');
		expect(tidyApplyInput(p, selection).merges[0]!.ids).toEqual(['usmc-full', 'usmc', 'us-mc']);
	});

	it('drops a group with nothing ticked, and brings it back', () => {
		const p = proposal();
		let selection = toggleTidyMergeGroup(initialTidySelection(p), 'mc');
		expect(selection.merges.mc!.entries).toEqual({
			'usmc-full': 'off',
			usmc: 'off',
			'us-mc': 'off'
		});
		expect(tidyApplyInput(p, selection).merges).toEqual([
			{ keep_id: 'm7', ids: ['m7b'], name: null }
		]);
		// 1 merged + 5 filings; the new name went with the group.
		expect(tidyChangeCount(p, selection)).toBe(6);
		selection = toggleTidyMergeGroup(selection, 'mc');
		expect(tidyApplyInput(p, selection).merges[0]!.ids).toEqual(['usmc-full', 'usmc', 'us-mc']);
	});

	it('sends no name when the kept card keeps its own', () => {
		const p = proposal();
		const selection = pickTidyMergeName(initialTidySelection(p), 'mc', 'Marine Corps');
		expect(tidyApplyInput(p, selection).merges[0]!.name).toBeNull();
		expect(tidyChangeCount(p, selection)).toBe(9);
		expect(tidyApplyInput(p, pickTidyMergeName(selection, 'mc', 'USMC')).merges[0]!.name).toBe(
			'USMC'
		);
	});

	it('never names the merged card after an entry that stays separate', () => {
		const p = proposal();
		const selection = toggleTidyMergeEntry(initialTidySelection(p), 'mc', 'usmc-full');
		expect(tidyMergeName(p.merges[0]!, selection)).toBe('Marine Corps');
		expect(tidyApplyInput(p, selection).merges[0]).toEqual({
			keep_id: 'mc',
			ids: ['usmc', 'us-mc'],
			name: null
		});
		const options = tidyNameOptions(p.merges[0]!, selection);
		expect(options.map((o) => [o.name, o.picked, o.available])).toEqual([
			['Marine Corps', true, true],
			['United States Marine Corps', false, false],
			['USMC', false, true],
			['US Marine Corps', false, true]
		]);
		// Ticking it again brings the picked name back.
		const back = toggleTidyMergeEntry(selection, 'mc', 'usmc-full');
		expect(tidyMergeName(p.merges[0]!, back)).toBe('United States Marine Corps');
	});

	it('offers every name once, with what each card carries', () => {
		const p = proposal();
		expect(tidyNameOptions(p.merges[0]!, initialTidySelection(p))).toEqual([
			{ name: 'Marine Corps', hint: '12 records', picked: false, available: true },
			{
				name: 'United States Marine Corps',
				hint: '20 records · 8 people',
				picked: true,
				available: true
			},
			{ name: 'USMC', hint: '5 records · 3 people', picked: false, available: true },
			{ name: 'US Marine Corps', hint: '1 record', picked: false, available: true }
		]);
		expect(tidyCountsHint({ records: 0, people: 1 })).toBe('1 person');
		expect(tidyCountsHint({ records: 0, people: 0 })).toBe('');
	});

	it('files one entry under the kept card instead of merging it', () => {
		const p = proposal();
		const selection = fileTidyMergeEntryInstead(initialTidySelection(p), 'mc', 'us-mc');
		const input = tidyApplyInput(p, selection);
		expect(input.merges[0]!.ids).toEqual(['usmc-full', 'usmc']);
		expect(input.file.at(-1)).toEqual({ id: 'us-mc', parent_id: 'mc' });
		// One merge became one filing: the count stays.
		expect(tidyChangeCount(p, selection)).toBe(10);
		// The group checkbox leaves a "file under instead" row where it is.
		const off = toggleTidyMergeGroup(selection, 'mc');
		expect(off.merges.mc!.entries['us-mc']).toBe('file');
		expect(tidyApplyInput(p, off).file.at(-1)).toEqual({ id: 'us-mc', parent_id: 'mc' });
		// Pressing it again, or ticking the entry, puts it back in the merge.
		expect(
			fileTidyMergeEntryInstead(selection, 'mc', 'us-mc').merges.mc!.entries['us-mc']
		).toBe('merge');
		expect(toggleTidyMergeEntry(selection, 'mc', 'us-mc').merges.mc!.entries['us-mc']).toBe(
			'merge'
		);
	});

	it('turns a group back on when every entry had been filed instead', () => {
		const p = proposal();
		const selection = fileTidyMergeEntryInstead(initialTidySelection(p), 'm7', 'm7b');
		expect(tidyApplyInput(p, selection).merges.map((g) => g.keep_id)).toEqual(['mc']);
		expect(toggleTidyMergeGroup(selection, 'm7').merges.m7!.entries).toEqual({ m7b: 'merge' });
	});

	it('ignores ids it does not know', () => {
		const selection = initialTidySelection(proposal());
		expect(toggleTidyMergeEntry(selection, 'nope', 'usmc')).toBe(selection);
		expect(toggleTidyMergeEntry(selection, 'mc', 'nope')).toBe(selection);
		expect(toggleTidyFile(selection, 'nope')).toBe(selection);
		expect(toggleTidyRename(selection, 'nope')).toBe(selection);
		expect(toggleTidyHide(selection, 'nope')).toBe(selection);
		expect(setTidyUnsure(selection, 'nope', 'file')).toBe(selection);
	});
});

describe('file, rename, hide and unsure operations', () => {
	it('unticks a filing', () => {
		const p = proposal();
		const selection = toggleTidyFile(initialTidySelection(p), 'soi');
		expect(tidyApplyInput(p, selection).file.map((row) => row.id)).toEqual([
			'marsoc',
			'm7',
			'sta',
			'brc'
		]);
		expect(tidyChangeCount(p, selection)).toBe(9);
	});

	it('sends a rename only when ticked, non-empty and different', () => {
		const p = proposal();
		const start = initialTidySelection(p);
		expect(tidyApplyInput(p, start).rename).toEqual([]);
		const ticked = toggleTidyRename(start, 'soi');
		expect(tidyApplyInput(p, ticked).rename).toEqual([
			{ id: 'soi', name: 'School of Infantry (SOI)' }
		]);
		expect(tidyChangeCount(p, ticked)).toBe(11);
		// Emptied or typed back to the current name: nothing to do, and not counted.
		expect(tidyApplyInput(p, editTidyRename(ticked, 'soi', '   ')).rename).toEqual([]);
		expect(tidyChangeCount(p, editTidyRename(ticked, 'soi', ' SOI '))).toBe(10);
		expect(tidyApplyInput(p, toggleTidyRename(ticked, 'soi')).rename).toEqual([]);
	});

	it('ticks a rename when its text is edited, and tidies the spacing', () => {
		const p = proposal();
		const selection = editTidyRename(initialTidySelection(p), 'soi', ' School  of Infantry ');
		expect(selection.rename.soi).toEqual({ on: true, text: ' School  of Infantry ' });
		expect(tidyApplyInput(p, selection).rename).toEqual([
			{ id: 'soi', name: 'School of Infantry' }
		]);
	});

	it('hides what is ticked', () => {
		const p = proposal();
		const selection = toggleTidyHide(initialTidySelection(p), 'bn');
		expect(tidyApplyInput(p, selection).hide).toEqual(['bn']);
		expect(tidyChangeCount(p, selection)).toBe(11);
	});

	it('files a row offered for hiding under the entry instead, and switches back', () => {
		const p = proposal();
		const hidden = toggleTidyHide(initialTidySelection(p), 'bn');
		const filed = fileTidyHideInstead(hidden, 'bn');
		expect(filed.hide.bn).toBe(false);
		expect(tidyApplyInput(p, filed).hide).toEqual([]);
		expect(tidyApplyInput(p, filed).file).toContainEqual({ id: 'bn', parent_id: 'mc' });
		expect(tidyChangeCount(p, filed)).toBe(11);
		expect(tidyTree(p, filed).root.children.map((child) => child.id)).toContain('bn');
		// Ticking Hide again takes it out of the filing; pressing the button again leaves it.
		const back = toggleTidyHide(filed, 'bn');
		expect(tidyApplyInput(p, back).hide).toEqual(['bn']);
		expect(tidyApplyInput(p, back).file).not.toContainEqual({ id: 'bn', parent_id: 'mc' });
		const left = fileTidyHideInstead(filed, 'bn');
		expect(tidyChangeCount(p, left)).toBe(10);
	});

	it('files an unsure row under the entry, or leaves it', () => {
		const p = proposal();
		const filed = setTidyUnsure(initialTidySelection(p), 'contract', 'file');
		expect(tidyApplyInput(p, filed).file.at(-1)).toEqual({ id: 'contract', parent_id: 'mc' });
		expect(tidyChangeCount(p, filed)).toBe(11);
		const left = setTidyUnsure(filed, 'contract', 'leave');
		expect(tidyApplyInput(p, left).file.map((row) => row.id)).not.toContain('contract');
	});
});

describe('the batch for a worked-through screen', () => {
	it('carries exactly what was ticked', () => {
		const p = proposal();
		let selection = initialTidySelection(p);
		selection = toggleTidyMergeEntry(selection, 'mc', 'us-mc');
		selection = pickTidyMergeName(selection, 'mc', 'USMC');
		selection = toggleTidyFile(selection, 'brc');
		selection = editTidyRename(selection, 'soi', 'School of Infantry');
		selection = toggleTidyHide(selection, 'bn');
		selection = setTidyUnsure(selection, 'committee', 'file');
		const plan = tidyPlan(p, selection);
		expect(plan.input).toEqual({
			entity_id: 'mc',
			merges: [
				{ keep_id: 'mc', ids: ['usmc-full', 'usmc'], name: 'USMC' },
				{ keep_id: 'm7', ids: ['m7b'], name: null }
			],
			file: [
				{ id: 'marsoc', parent_id: 'mc' },
				{ id: 'm7', parent_id: 'mc' },
				{ id: 'sta', parent_id: 'm7' },
				{ id: 'soi', parent_id: 'mc' },
				{ id: 'committee', parent_id: 'mc' }
			],
			rename: [{ id: 'soi', name: 'School of Infantry' }],
			hide: ['bn']
		});
		// 2 merged + name, 1 merged, 5 filings, 1 rename, 1 hide.
		expect(plan).toMatchObject({ count: 11, sending: 11, held: 0 });
	});

	it('never hides an entry that is also kept or merged', () => {
		const p = proposal();
		p.hide.push(
			{ ...ref('usmc', 'USMC', 5, 3), context: null, why: null },
			{ ...ref('m7', '7th Marines', 4, 1), context: null, why: null },
			{ ...ref('mc', 'Marine Corps', 12, 0), context: null, why: null }
		);
		let selection = initialTidySelection(p);
		for (const id of ['bn', 'usmc', 'm7', 'mc']) selection = toggleTidyHide(selection, id);
		expect(tidyApplyInput(p, selection).hide).toEqual(['bn']);
		// Once USMC is out of the merge it can be hidden.
		selection = toggleTidyMergeEntry(selection, 'mc', 'usmc');
		expect(tidyApplyInput(p, selection).hide).toEqual(['bn', 'usmc']);
	});

	it('never merges one entry into two cards, or merges away a card that is kept', () => {
		const p = proposal();
		p.merges[1]!.entries.push(
			{ ...ref('usmc', 'USMC', 5, 3), why: null },
			{ ...ref('mc', 'Marine Corps', 12, 0), why: null }
		);
		const input = tidyApplyInput(p, initialTidySelection(p));
		expect(input.merges[0]!.ids).toEqual(['usmc-full', 'usmc', 'us-mc']);
		expect(input.merges[1]!.ids).toEqual(['m7b']);
	});
});

describe('limits', () => {
	it('cuts each list to what one go takes and says how much is waiting', () => {
		const p = proposal();
		const many = TIDY_APPLY_LIMITS.file + 7;
		p.merges = [];
		p.rename = [];
		p.hide = [];
		p.unsure = [];
		p.file = Array.from({ length: many }, (_, i) => ({
			...ref(`unit-${i}`, `Unit ${i}`),
			parent_id: 'mc',
			parent_name: 'Marine Corps',
			context: null,
			why: null
		}));
		const plan = tidyPlan(p, initialTidySelection(p));
		expect(plan.input.file).toHaveLength(TIDY_APPLY_LIMITS.file);
		expect(plan.input.file[0]).toEqual({ id: 'unit-0', parent_id: 'mc' });
		expect(plan).toMatchObject({ count: many, sending: TIDY_APPLY_LIMITS.file, held: 7 });
		expect(tidyChangeCount(p, initialTidySelection(p))).toBe(many);
		// The picture shows what will be applied.
		expect(tidyTree(p, initialTidySelection(p)).root.children).toHaveLength(
			TIDY_APPLY_LIMITS.file
		);
	});

	it('cuts a long merge, too many merges, renames and hides', () => {
		const p = proposal();
		p.file = [];
		p.unsure = [];
		p.merges = Array.from({ length: TIDY_APPLY_LIMITS.merges + 1 }, (_, g) => ({
			keep: ref(`keep-${g}`, `Keep ${g}`),
			entries: Array.from(
				{ length: g === 0 ? TIDY_APPLY_LIMITS.perMerge + 2 : 1 },
				(_, i) => ({ ...ref(`double-${g}-${i}`, `Keep ${g}`), why: null })
			),
			suggested_name: `Keep ${g}`
		}));
		p.rename = Array.from({ length: TIDY_APPLY_LIMITS.rename + 3 }, (_, i) => ({
			id: `r-${i}`,
			name: `R${i}`,
			new_name: `Renamed ${i}`
		}));
		p.hide = Array.from({ length: TIDY_APPLY_LIMITS.hide + 4 }, (_, i) => ({
			...ref(`h-${i}`, `Word ${i}`),
			context: null,
			why: null
		}));
		let selection = initialTidySelection(p);
		for (const row of p.rename) selection = toggleTidyRename(selection, row.id);
		for (const row of p.hide) selection = toggleTidyHide(selection, row.id);
		const plan = tidyPlan(p, selection);
		expect(plan.input.merges).toHaveLength(TIDY_APPLY_LIMITS.merges);
		expect(plan.input.merges[0]!.ids).toHaveLength(TIDY_APPLY_LIMITS.perMerge);
		expect(plan.input.rename).toHaveLength(TIDY_APPLY_LIMITS.rename);
		expect(plan.input.hide).toHaveLength(TIDY_APPLY_LIMITS.hide);
		// 2 over in the long merge, 1 whole merge, 3 renames, 4 hides.
		expect(plan.held).toBe(10);
		expect(plan.count).toBe(plan.sending + plan.held);
	});
});

describe('the "After you apply" tree', () => {
	it('shows the merged name, the other names, and filings nested under their parent', () => {
		const p = proposal();
		const tree = tidyTree(p, initialTidySelection(p));
		expect(tree.root.name).toBe('United States Marine Corps');
		expect(tree.root.aka).toEqual(['Marine Corps', 'USMC', 'US Marine Corps']);
		expect(tree.root.children.map((node) => node.name)).toEqual([
			'MARSOC',
			'7th Marines',
			'SOI'
		]);
		const m7 = tree.root.children[1]!;
		expect(m7.aka).toEqual(['7TH MARINES']);
		expect(m7.children.map((node) => node.name)).toEqual(['7th Marines STA Platoon']);
		// Filed under a card that is not on the tree: top level, with where it goes.
		expect(tree.elsewhere.map((node) => [node.name, node.parentName])).toEqual([
			['BRC', 'Recon']
		]);
	});

	it('keeps the entry under its own name when its merge is unticked', () => {
		const p = proposal();
		const tree = tidyTree(p, toggleTidyMergeGroup(initialTidySelection(p), 'mc'));
		expect(tree.root.name).toBe('Marine Corps');
		expect(tree.root.aka).toEqual([]);
	});

	it('lists only the names really merged in', () => {
		const p = proposal();
		let selection = pickTidyMergeName(initialTidySelection(p), 'mc', 'Marine Corps');
		selection = toggleTidyMergeEntry(selection, 'mc', 'us-mc');
		const tree = tidyTree(p, selection);
		expect(tree.root.name).toBe('Marine Corps');
		expect(tree.root.aka).toEqual(['United States Marine Corps', 'USMC']);
	});

	it('shows a ticked rename, and moves a child up when its parent is unticked', () => {
		const p = proposal();
		let selection = toggleTidyRename(initialTidySelection(p), 'soi');
		selection = toggleTidyFile(selection, 'm7');
		const tree = tidyTree(p, selection);
		expect(tree.root.children.map((node) => node.name)).toEqual([
			'MARSOC',
			'School of Infantry (SOI)'
		]);
		expect(tree.elsewhere.map((node) => [node.name, node.parentName])).toEqual([
			['7th Marines STA Platoon', '7th Marines'],
			['BRC', 'Recon']
		]);
	});

	it('nests an unsure row and a "file under instead" entry where they go', () => {
		const p = proposal();
		let selection = setTidyUnsure(initialTidySelection(p), 'contract', 'file');
		selection = fileTidyMergeEntryInstead(selection, 'm7', 'm7b');
		const tree = tidyTree(p, selection);
		expect(tree.root.children.map((node) => node.name)).toEqual([
			'MARSOC',
			'7th Marines',
			'SOI',
			'Usmc Contract'
		]);
		expect(tree.root.children[1]!.children.map((node) => node.name)).toEqual([
			'7th Marines STA Platoon',
			'7TH MARINES'
		]);
		expect(tree.root.children[1]!.aka).toEqual([]);
	});

	it('does not loop on filings that point at each other', () => {
		const p = proposal();
		p.merges = [];
		p.file = [
			{ ...ref('a', 'A'), parent_id: 'b', parent_name: 'B', context: null, why: null },
			{ ...ref('b', 'B'), parent_id: 'a', parent_name: 'A', context: null, why: null }
		];
		const tree = tidyTree(p, initialTidySelection(p));
		expect(tree.root.children).toEqual([]);
		expect(tree.elsewhere.map((node) => [node.name, node.parentName])).toEqual([
			['A', 'B'],
			['B', 'A']
		]);
	});
});

describe('wording', () => {
	it('prints a tiny price in thousandths of a dollar', () => {
		expect(formatTidyCost(0.002)).toBe('$0.002');
		expect(formatTidyCost(0.0021)).toBe('$0.002');
		expect(formatTidyCost(0.05)).toBe('$0.05');
		expect(formatTidyCost(0.0001)).toBe('less than $0.001');
		expect(formatTidyCost(0)).toBe('less than $0.001');
	});

	it('names only what happened', () => {
		expect(tidyDoneLine({ merged: 3, filed: 13, renamed: 2, hidden: 1 })).toBe(
			'3 merged, 13 filed, 2 renamed, 1 hidden'
		);
		expect(tidyDoneLine({ merged: 0, filed: 2, renamed: 0, hidden: 0 })).toBe('2 filed');
		expect(tidyDoneLine({ merged: 0, filed: 0, renamed: 0, hidden: 0 })).toBe('');
	});
});
