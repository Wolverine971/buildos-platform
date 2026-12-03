// apps/web/src/lib/components/knowledge/tidy-plan.ts
//
// What is ticked on the "Tidy up around one entry" screen (tasker 174), and what that turns
// into: the batch to send, the number on the Apply button, and the "After you apply" tree.
// No Svelte and no I/O, so every rule here is unit-tested without a page.
//
// Defaults follow how sure each kind of suggestion is: merges and filings start ticked, clearer
// names and hides start unticked (they are guesses), and "not sure" rows start on "Leave it".

import {
	TIDY_APPLY_LIMITS,
	type TidyApplyInput,
	type TidyEntryRef,
	type TidyMergeGroup,
	type TidyProposal
} from '@buildos/shared-agent-ops/knowledge';

/** One entry of a merge group: fold it in, file it under the kept card instead, or leave it. */
export type TidyMergeEntryChoice = 'merge' | 'file' | 'off';
export type TidyUnsureChoice = 'file' | 'leave';

export interface TidyMergeChoice {
	/** The name picked for the merged card. Used only while its own card is part of the merge. */
	name: string;
	entries: Record<string, TidyMergeEntryChoice>;
}

/** Plain data, replaced (never mutated) by every operation below. */
export interface TidySelection {
	/** By the id of the card each group merges into. */
	merges: Record<string, TidyMergeChoice>;
	file: Record<string, boolean>;
	rename: Record<string, { on: boolean; text: string }>;
	hide: Record<string, boolean>;
	/** Rows offered for hiding that the owner filed under the entry instead. */
	hideFile?: Record<string, boolean>;
	unsure: Record<string, TidyUnsureChoice>;
}

/** The longest name the server takes. */
export const TIDY_NAME_MAX = 160;

const tidyText = (text: string) => text.replace(/\s+/g, ' ').trim();

export function initialTidySelection(proposal: TidyProposal): TidySelection {
	return {
		merges: Object.fromEntries(
			proposal.merges.map((group) => [
				group.keep.id,
				{
					name: group.suggested_name,
					entries: Object.fromEntries(
						group.entries.map((entry) => [entry.id, 'merge' as const])
					)
				}
			])
		),
		file: Object.fromEntries(proposal.file.map((row) => [row.id, true])),
		rename: Object.fromEntries(
			proposal.rename.map((row) => [row.id, { on: false, text: row.new_name }])
		),
		hide: Object.fromEntries(proposal.hide.map((row) => [row.id, false])),
		unsure: Object.fromEntries(proposal.unsure.map((row) => [row.id, 'leave' as const]))
	};
}

function withMerge(
	selection: TidySelection,
	keepId: string,
	change: (choice: TidyMergeChoice) => TidyMergeChoice
): TidySelection {
	const choice = selection.merges[keepId];
	if (!choice) return selection;
	const next = change(choice);
	if (next === choice) return selection;
	return { ...selection, merges: { ...selection.merges, [keepId]: next } };
}

/** Tick or untick one entry of a merge. Ticking an entry that was "file under instead" merges it. */
export function toggleTidyMergeEntry(
	selection: TidySelection,
	keepId: string,
	entryId: string
): TidySelection {
	return withMerge(selection, keepId, (choice) =>
		entryId in choice.entries
			? {
					...choice,
					entries: {
						...choice.entries,
						[entryId]: choice.entries[entryId] === 'merge' ? 'off' : 'merge'
					}
				}
			: choice
	);
}

/**
 * The checkbox on the whole group. On when any entry merges. Turning it off unticks those and
 * leaves "file under instead" rows as they are; turning it on ticks the unticked ones (or all
 * of them, when every entry had been moved to "file under instead").
 */
export function toggleTidyMergeGroup(selection: TidySelection, keepId: string): TidySelection {
	return withMerge(selection, keepId, (choice) => {
		const states = Object.values(choice.entries);
		const on = states.includes('merge');
		const from: TidyMergeEntryChoice = on ? 'merge' : states.includes('off') ? 'off' : 'file';
		const to: TidyMergeEntryChoice = on ? 'off' : 'merge';
		return {
			...choice,
			entries: Object.fromEntries(
				Object.entries(choice.entries).map(([id, state]) => [
					id,
					state === from ? to : state
				])
			)
		};
	});
}

export function pickTidyMergeName(
	selection: TidySelection,
	keepId: string,
	name: string
): TidySelection {
	return withMerge(selection, keepId, (choice) => ({ ...choice, name }));
}

/**
 * "File under instead": the entry leaves the merge and is filed under the card the group keeps.
 * Pressing it again puts the entry back in the merge.
 */
export function fileTidyMergeEntryInstead(
	selection: TidySelection,
	keepId: string,
	entryId: string
): TidySelection {
	return withMerge(selection, keepId, (choice) =>
		entryId in choice.entries
			? {
					...choice,
					entries: {
						...choice.entries,
						[entryId]: choice.entries[entryId] === 'file' ? 'merge' : 'file'
					}
				}
			: choice
	);
}

export function toggleTidyFile(selection: TidySelection, id: string): TidySelection {
	if (!(id in selection.file)) return selection;
	return { ...selection, file: { ...selection.file, [id]: !selection.file[id] } };
}

export function toggleTidyRename(selection: TidySelection, id: string): TidySelection {
	const row = selection.rename[id];
	if (!row) return selection;
	return { ...selection, rename: { ...selection.rename, [id]: { ...row, on: !row.on } } };
}

/** Typing a name ticks its row: someone who writes a name wants it. Emptying it does not untick. */
export function editTidyRename(selection: TidySelection, id: string, text: string): TidySelection {
	const row = selection.rename[id];
	if (!row) return selection;
	return {
		...selection,
		rename: {
			...selection.rename,
			[id]: { on: row.on || Boolean(tidyText(text)), text: text.slice(0, TIDY_NAME_MAX) }
		}
	};
}

/** Ticking Hide on a row that was moved to "file under instead" moves it back to hiding. */
export function toggleTidyHide(selection: TidySelection, id: string): TidySelection {
	if (!(id in selection.hide)) return selection;
	const on = !selection.hide[id];
	return {
		...selection,
		hide: { ...selection.hide, [id]: on },
		hideFile: on ? { ...selection.hideFile, [id]: false } : selection.hideFile
	};
}

/**
 * "File under {entry} instead" on a row offered for hiding: the AI took a course or team for a
 * stray word. Turns hiding off for the row. Pressing it again leaves the row alone.
 */
export function fileTidyHideInstead(selection: TidySelection, id: string): TidySelection {
	if (!(id in selection.hide)) return selection;
	const on = !selection.hideFile?.[id];
	return {
		...selection,
		hide: on ? { ...selection.hide, [id]: false } : selection.hide,
		hideFile: { ...selection.hideFile, [id]: on }
	};
}

export function setTidyUnsure(
	selection: TidySelection,
	id: string,
	choice: TidyUnsureChoice
): TidySelection {
	if (!(id in selection.unsure)) return selection;
	return { ...selection, unsure: { ...selection.unsure, [id]: choice } };
}

/** What one entry of a merge group is set to. Unknown ids read as left out. */
export function tidyMergeEntryChoice(
	selection: TidySelection,
	keepId: string,
	entryId: string
): TidyMergeEntryChoice {
	return selection.merges[keepId]?.entries[entryId] ?? 'off';
}

/** The entries of a group that are ticked to merge. */
export function tidyMergedEntries(
	group: TidyMergeGroup,
	selection: TidySelection
): TidyMergeGroup['entries'] {
	return group.entries.filter(
		(entry) => tidyMergeEntryChoice(selection, group.keep.id, entry.id) === 'merge'
	);
}

/**
 * The name the merged card will carry: the picked one while its card is part of the merge,
 * otherwise the kept card's own. (Naming the merged card after an entry that stays separate
 * would leave two cards with one name.)
 */
export function tidyMergeName(group: TidyMergeGroup, selection: TidySelection): string {
	const picked = selection.merges[group.keep.id]?.name ?? group.keep.name;
	if (picked === group.keep.name) return picked;
	return tidyMergedEntries(group, selection).some((entry) => entry.name === picked)
		? picked
		: group.keep.name;
}

/** "12 records · 3 people". Empty when the entry carries neither. */
export function tidyCountsHint(ref: Pick<TidyEntryRef, 'records' | 'people'>): string {
	return [
		ref.records ? `${ref.records} ${ref.records === 1 ? 'record' : 'records'}` : null,
		ref.people ? `${ref.people} ${ref.people === 1 ? 'person' : 'people'}` : null
	]
		.filter(Boolean)
		.join(' · ');
}

export interface TidyNameOption {
	name: string;
	hint: string;
	picked: boolean;
	/** False while the only card carrying this name is not part of the merge. */
	available: boolean;
}

/** Every name in a group, once each: the kept card's first, then each entry's. */
export function tidyNameOptions(group: TidyMergeGroup, selection: TidySelection): TidyNameOption[] {
	const merged = new Set(tidyMergedEntries(group, selection).map((entry) => entry.id));
	const name = tidyMergeName(group, selection);
	const options = new Map<string, TidyNameOption>();
	for (const ref of [group.keep, ...group.entries]) {
		const available = ref.id === group.keep.id || merged.has(ref.id);
		const seen = options.get(ref.name);
		if (seen) {
			// Two cards with one name: the name is on offer when either is in the merge.
			if (available && !seen.available) {
				seen.available = true;
				seen.hint = tidyCountsHint(ref);
			}
			continue;
		}
		options.set(ref.name, {
			name: ref.name,
			hint: tidyCountsHint(ref),
			picked: ref.name === name,
			available
		});
	}
	return [...options.values()];
}

/** The new name on a ticked rename row, or null when the row would change nothing. */
function renameOf(
	selection: TidySelection,
	row: { id: string; name: string } | undefined
): string | null {
	if (!row) return null;
	const pick = selection.rename[row.id];
	if (!pick?.on) return null;
	const text = tidyText(pick.text).slice(0, TIDY_NAME_MAX).trim();
	return text && text !== row.name ? text : null;
}

export interface TidyPlan {
	/** What Apply sends: never more than one go can take. */
	input: TidyApplyInput;
	/** Every change that is ticked. */
	count: number;
	/** How many of those `input` carries. */
	sending: number;
	/** Ticked but over the limit for one go: these wait for the next run. */
	held: number;
}

const changesIn = (input: TidyApplyInput) =>
	input.merges.reduce((sum, group) => sum + group.ids.length + (group.name ? 1 : 0), 0) +
	input.file.length +
	input.rename.length +
	input.hide.length;

/**
 * The batch for what is ticked. Filings come from four places: the "File under it" rows, merge
 * entries moved to "file under instead" (under the card their group keeps), "not sure" rows
 * answered "File under", and rows offered for hiding moved to "file under instead" (both under
 * the entry itself). An entry is never both merged and hidden, and never merged into two cards.
 */
export function tidyPlan(proposal: TidyProposal, selection: TidySelection): TidyPlan {
	const groups = proposal.merges
		.map((group) => ({ group, merged: tidyMergedEntries(group, selection) }))
		.filter(({ merged }) => merged.length > 0);
	const kept = new Set(groups.map(({ group }) => group.keep.id));
	const mergedAway = new Set<string>();
	const merges: TidyApplyInput['merges'] = [];
	for (const { group, merged } of groups) {
		const ids = merged
			.map((entry) => entry.id)
			.filter((id) => id !== group.keep.id && !kept.has(id) && !mergedAway.has(id));
		if (!ids.length) continue;
		for (const id of ids) mergedAway.add(id);
		const name = tidyMergeName(group, selection);
		merges.push({ keep_id: group.keep.id, ids, name: name === group.keep.name ? null : name });
	}

	const file: TidyApplyInput['file'] = [];
	const filed = new Set<string>();
	const addFile = (id: string, parentId: string) => {
		if (id === parentId || filed.has(id) || mergedAway.has(id)) return;
		filed.add(id);
		file.push({ id, parent_id: parentId });
	};
	for (const row of proposal.file) if (selection.file[row.id]) addFile(row.id, row.parent_id);
	for (const group of proposal.merges)
		for (const entry of group.entries)
			if (selection.merges[group.keep.id]?.entries[entry.id] === 'file')
				addFile(entry.id, group.keep.id);
	for (const row of proposal.unsure)
		if (selection.unsure[row.id] === 'file') addFile(row.id, proposal.entity.id);
	for (const row of proposal.hide)
		if (selection.hideFile?.[row.id]) addFile(row.id, proposal.entity.id);

	const rename: TidyApplyInput['rename'] = [];
	const renamed = new Set<string>();
	for (const row of proposal.rename) {
		const name = renameOf(selection, row);
		if (!name || renamed.has(row.id) || mergedAway.has(row.id)) continue;
		renamed.add(row.id);
		rename.push({ id: row.id, name });
	}

	const hide = [
		...new Set(
			proposal.hide
				.filter((row) => selection.hide[row.id])
				.map((row) => row.id)
				.filter(
					(id) =>
						id !== proposal.entity.id &&
						!kept.has(id) &&
						!mergedAway.has(id) &&
						!filed.has(id)
				)
		)
	];

	const all: TidyApplyInput = { entity_id: proposal.entity.id, merges, file, rename, hide };
	const input: TidyApplyInput = {
		entity_id: proposal.entity.id,
		merges: merges
			.slice(0, TIDY_APPLY_LIMITS.merges)
			.map((group) => ({ ...group, ids: group.ids.slice(0, TIDY_APPLY_LIMITS.perMerge) })),
		file: file.slice(0, TIDY_APPLY_LIMITS.file),
		rename: rename.slice(0, TIDY_APPLY_LIMITS.rename),
		hide: hide.slice(0, TIDY_APPLY_LIMITS.hide)
	};
	const count = changesIn(all);
	const sending = changesIn(input);
	return { input, count, sending, held: count - sending };
}

/**
 * How many changes are ticked: one per entry merged in, filed, renamed or hidden, plus one for
 * a merged card that takes a name other than its own.
 */
export function tidyChangeCount(proposal: TidyProposal, selection: TidySelection): number {
	return tidyPlan(proposal, selection).count;
}

export function tidyApplyInput(proposal: TidyProposal, selection: TidySelection): TidyApplyInput {
	return tidyPlan(proposal, selection).input;
}

export interface TidyTreeNode {
	id: string;
	/** The name it will carry after Apply. */
	name: string;
	/** Other names folded into it by a ticked merge. */
	aka: string[];
	/** Set when it sits at the top level: the card it is filed under, which is not on this tree. */
	parentName: string | null;
	children: TidyTreeNode[];
}

export interface TidyTree {
	root: TidyTreeNode;
	/** Ticked filings under a card that is neither the entry nor another ticked filing. */
	elsewhere: TidyTreeNode[];
}

/** The "After you apply" picture: the entry, and what is ticked to be filed, nested. */
export function tidyTree(proposal: TidyProposal, selection: TidySelection): TidyTree {
	// What will be sent, so the picture never shows more than one go applies.
	const { input } = tidyPlan(proposal, selection);
	const groupOf = new Map(proposal.merges.map((group) => [group.keep.id, group]));
	const renameRow = new Map(proposal.rename.map((row) => [row.id, row]));
	const sentMerge = new Map(input.merges.map((group) => [group.keep_id, group]));
	const refs = new Map<string, { name: string }>();
	for (const row of [
		proposal.entity,
		...proposal.file,
		...proposal.unsure,
		...proposal.hide,
		...proposal.merges.flatMap((group) => [group.keep, ...group.entries])
	])
		if (!refs.has(row.id)) refs.set(row.id, row);
	const parentNameOf = new Map(proposal.file.map((row) => [row.parent_id, row.parent_name]));

	const node = (id: string): TidyTreeNode => {
		const own = refs.get(id)?.name ?? '';
		const group = groupOf.get(id);
		const sent = sentMerge.get(id);
		const merged = group && sent ? (sent.name ?? group.keep.name) : own;
		const name = renameOf(selection, renameRow.get(id)) ?? merged;
		const aka =
			group && sent
				? [
						...new Set([
							group.keep.name,
							...group.entries
								.filter((entry) => sent.ids.includes(entry.id))
								.map((entry) => entry.name)
						])
					].filter((other) => other !== name)
				: [];
		return { id, name, aka, parentName: null, children: [] };
	};

	const rootId = proposal.entity.id;
	const root = node(rootId);
	const nodes = new Map(input.file.map((row) => [row.id, node(row.id)]));
	const parentOf = new Map(input.file.map((row) => [row.id, row.parent_id]));
	/** Whether following "filed under" from here ends at the entry or at a card off the tree. */
	const settles = (id: string): boolean => {
		const seen = new Set<string>();
		for (let at: string | undefined = id; at !== undefined; at = parentOf.get(at)) {
			if (seen.has(at)) return false;
			seen.add(at);
		}
		return true;
	};
	const elsewhere: TidyTreeNode[] = [];
	for (const row of input.file) {
		const child = nodes.get(row.id)!;
		const parent = nodes.get(row.parent_id);
		if (row.parent_id === rootId) root.children.push(child);
		else if (parent && settles(row.id)) parent.children.push(child);
		else {
			child.parentName =
				parent?.name ??
				refs.get(row.parent_id)?.name ??
				parentNameOf.get(row.parent_id) ??
				null;
			elsewhere.push(child);
		}
	}
	return { root, elsewhere };
}

/** "$0.002". A price too small to print in thousandths reads "less than $0.001". */
export function formatTidyCost(usd: number): string {
	if (!Number.isFinite(usd) || usd <= 0) return 'less than $0.001';
	if (usd >= 0.01) return `$${usd.toFixed(2)}`;
	return usd < 0.0005 ? 'less than $0.001' : `$${usd.toFixed(3)}`;
}

/** "3 merged, 13 filed, 2 renamed, 1 hidden": only what happened. Empty when nothing did. */
export function tidyDoneLine(result: {
	merged: number;
	filed: number;
	renamed: number;
	hidden: number;
}): string {
	return [
		result.merged ? `${result.merged} merged` : null,
		result.filed ? `${result.filed} filed` : null,
		result.renamed ? `${result.renamed} renamed` : null,
		result.hidden ? `${result.hidden} hidden` : null
	]
		.filter(Boolean)
		.join(', ');
}
