// apps/web/src/lib/components/knowledge/tidy-progress.ts
//
// What a tidy-up run is doing, in plain words (tasker 174). The server reports each step as it
// happens (`TidyProgress`); this turns that stream into the rows the dialog shows while you
// wait, and into the one-line "How this was found" kept on the review screen.
//
// One row per step, in the order the steps first arrive. A step that reports twice (started,
// then finished) keeps its place and changes its words. No Svelte and no I/O.

import type { TidyProgress } from '@buildos/shared-agent-ops/knowledge';

export interface TidyProgressRow {
	/** The step: 'scan', 'gather', 'widen', 'sort' or 'names'. Stable across its two reports. */
	key: string;
	state: 'done' | 'active';
	title: string;
	detail?: string;
	/** Names worth showing: what the AI picked, or the candidates being sorted. */
	chips?: string[];
	/** Candidates beyond the ones in `chips`. */
	more?: number;
	/** A step that uses no AI and costs nothing. */
	free?: boolean;
}

/** Numbers read the same on every machine: "1,145". */
const n = (value: number) => Math.max(0, Math.round(value)).toLocaleString('en-US');
const count = (value: number, one: string, many = `${one}s`) =>
	`${n(value)} ${value === 1 ? one : many}`;

const RELATION_WORDS: Record<string, string> = {
	same: 'same thing',
	part: 'part of it',
	parent: 'it belongs to this'
};

/** "Marine Corps, USMC, Recon and 2 more". */
function nameList(names: readonly string[], max = 3): string {
	const shown = names.slice(0, max).join(', ');
	return names.length > max ? `${shown} and ${n(names.length - max)} more` : shown;
}

interface BuiltRow extends TidyProgressRow {
	/** The words a started step takes if a later step arrives before it reports back. */
	doneTitle?: string;
}

function rowFor(event: TidyProgress, before: BuiltRow | undefined): BuiltRow {
	switch (event.step) {
		case 'scan': {
			const breakdown = [
				event.by_name ? `${n(event.by_name)} by name` : null,
				event.by_filing ? `${n(event.by_filing)} already filed under it` : null,
				event.by_records ? `${n(event.by_records)} in the same records` : null,
				event.by_people ? `${n(event.by_people)} through the same people` : null
			].filter(Boolean);
			return {
				key: 'scan',
				state: 'done',
				title: `Looked through your ${count(event.organizations, 'organization')}`,
				detail: event.found
					? `Found ${n(event.found)} that ${event.found === 1 ? 'shares' : 'share'} a name, a record or a person with it${breakdown.length ? `: ${breakdown.join(' · ')}` : ''}`
					: 'None of them shares a name, a record or a person with it.',
				free: true
			};
		}
		case 'gather': {
			if (event.state === 'start')
				return {
					key: 'gather',
					state: 'active',
					title: 'AI is reading your list of names…',
					doneTitle: 'AI read your list of names',
					detail: 'Looking for the same organization under another name, and for its parts.'
				};
			const picked = event.picked.length;
			return {
				key: 'gather',
				state: 'done',
				title: 'AI read your list of names',
				detail: picked
					? `Picked ${n(picked)}${event.added > 0 ? `, ${n(event.added)} of them new` : ''}`
					: 'Nothing else on your list looks like the same organization.',
				...(picked
					? {
							chips: event.picked.map((pick) => {
								const words = RELATION_WORDS[pick.relation];
								return words ? `${pick.name} · ${words}` : pick.name;
							})
						}
					: {})
			};
		}
		case 'widen':
			return {
				key: 'widen',
				state: 'done',
				title: `Looked again around ${nameList(event.around)}`,
				detail: `Now ${count(event.found, 'candidate')}`,
				free: true
			};
		case 'sort': {
			if (event.state === 'start') {
				const more = event.candidates - event.names.length;
				return {
					key: 'sort',
					state: 'active',
					title: `AI is sorting ${count(event.candidates, 'candidate')}…`,
					doneTitle: `Sorted ${count(event.candidates, 'candidate')}`,
					detail: 'Each one with a line from your records: same thing, part of it, saved by mistake, or not related.',
					...(event.names.length ? { chips: event.names } : {}),
					...(more > 0 ? { more } : {})
				};
			}
			const total = event.same + event.part + event.not_org + event.unsure + event.unrelated;
			const parts = [
				event.same ? `${n(event.same)} the same thing` : null,
				event.part
					? `${n(event.part)} ${event.part === 1 ? 'belongs' : 'belong'} under it`
					: null,
				event.not_org
					? `${n(event.not_org)} ${event.not_org === 1 ? 'looks' : 'look'} saved by mistake`
					: null,
				event.unsure ? `${n(event.unsure)} unsure` : null,
				event.unrelated ? `${n(event.unrelated)} not related` : null
			].filter(Boolean);
			return {
				key: 'sort',
				state: 'done',
				// The count it started with, when that was heard: the two always agree.
				title: before?.doneTitle ?? `Sorted ${count(total, 'candidate')}`,
				...(parts.length ? { detail: parts.join(' · ') } : {})
			};
		}
		case 'names': {
			if (event.state === 'start')
				return {
					key: 'names',
					state: 'active',
					title: `AI is checking ${count(event.count, 'unclear name')}…`,
					doneTitle: `Checked ${count(event.count, 'unclear name')}`,
					detail: 'Abbreviations and names in ALL CAPITALS.'
				};
			return {
				key: 'names',
				state: 'done',
				title: event.count
					? `Suggested ${count(event.count, 'clearer name')}`
					: 'No clearer names to suggest'
			};
		}
	}
}

/**
 * The rows to show for the steps heard so far. Only the last row can still be working: once a
 * later step arrives, everything before it is done. With `finished` (the run came back) every
 * row is done. Before anything is heard there is one working row, so the wait never starts
 * empty.
 */
export function tidyProgressRows(
	events: readonly TidyProgress[],
	finished = false
): TidyProgressRow[] {
	const rows = new Map<string, BuiltRow>();
	for (const event of events) {
		const row = rowFor(event, rows.get(event.step));
		rows.set(row.key, row);
	}
	if (!rows.size)
		return finished
			? []
			: [{ key: 'scan', state: 'active', title: 'Looking through your organizations…' }];
	const built = [...rows.values()];
	return built.map(({ doneTitle, ...row }, index) => {
		if (row.state === 'done' || (!finished && index === built.length - 1)) return row;
		// Overtaken before it reported back: it is done, and the names it was working through
		// are no longer news.
		const { chips: _chips, more: _more, ...rest } = row;
		return { ...rest, state: 'done' as const, title: doneTitle ?? row.title };
	});
}

/**
 * "looked through 1,145 organizations, AI read the names, sorted 65 candidates": the run in one
 * line, for the review screen. Empty when nothing was heard.
 */
export function tidyProgressSummary(events: readonly TidyProgress[]): string {
	const parts: string[] = [];
	let sorting: number | null = null;
	let sorted: number | null = null;
	let scanned: number | null = null;
	let read = false;
	for (const event of events) {
		if (event.step === 'scan') scanned = event.organizations;
		else if (event.step === 'gather') read = true;
		else if (event.step === 'sort') {
			if (event.state === 'start') sorting = event.candidates;
			else sorted = event.same + event.part + event.not_org + event.unsure + event.unrelated;
		}
	}
	if (scanned !== null) parts.push(`looked through ${count(scanned, 'organization')}`);
	if (read) parts.push('AI read the names');
	const candidates = sorting ?? sorted;
	if (candidates !== null) parts.push(`sorted ${count(candidates, 'candidate')}`);
	return parts.join(', ');
}
