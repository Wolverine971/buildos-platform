// apps/web/src/lib/components/knowledge/KnowledgeTidyDialog.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, expect, it, vi } from 'vitest';
import KnowledgeTidyDialog from './KnowledgeTidyDialog.svelte';
import {
	knowledgeApi,
	type TidyApplyResult,
	type TidyProgress,
	type TidyProposal
} from './knowledge-client';
import { toastService } from '$lib/stores/toast.store';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

const ref = (id: string, name: string, records = 0, people = 0) => ({ id, name, records, people });

function proposal(): TidyProposal {
	return {
		entity: ref('mc', 'Marine Corps', 12, 0),
		looked_at: 63,
		merges: [
			{
				keep: ref('mc', 'Marine Corps', 12, 0),
				entries: [
					{ ...ref('usmc', 'USMC', 5, 3), why: 'abbreviation of the same' },
					{ ...ref('us-mc', 'US Marine Corps', 1, 0), why: null }
				],
				suggested_name: 'Marine Corps'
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
				...ref('soi', 'SOI', 1, 0),
				parent_id: 'mc',
				parent_name: 'Marine Corps',
				context: null,
				why: 'training school'
			}
		],
		already_filed: 4,
		rename: [{ id: 'soi', name: 'SOI', new_name: 'School of Infantry (SOI)' }],
		hide: [
			{
				...ref('bn', 'Battalion', 1, 0),
				context: 'his written bios say Battalion',
				why: 'a common word'
			}
		],
		unsure: [
			{ ...ref('contract', 'Usmc Contract', 0, 1), context: 'A contact company field.' }
		],
		left_alone: 40,
		left_alone_sample: ['Vercel', 'Reddit', 'Uber', 'Google']
	};
}

function applied(over: Partial<TidyApplyResult> = {}): TidyApplyResult {
	return {
		batch_id: 'batch-1',
		undoable: true,
		merged: 2,
		filed: 2,
		renamed: 0,
		hidden: 0,
		kept_ids: ['mc'],
		merged_ids: ['usmc', 'us-mc'],
		problems: [],
		...over
	};
}

/**
 * Open the dialog with every call it can make replaced: nothing here reaches the paid read.
 */
function open(options: { runsLeft?: number; statusFails?: boolean; found?: TidyProposal } = {}) {
	vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
	const status = vi.spyOn(knowledgeApi, 'tidyStatus');
	if (options.statusFails) status.mockRejectedValue(new Error('offline'));
	else
		status.mockResolvedValue({
			runs_left: options.runsLeft ?? 3,
			daily_runs: 5,
			estimate_usd: 0.002
		});
	// The live read is the only one the dialog uses. Here it reports no steps and answers at once.
	const tidy = vi.spyOn(knowledgeApi, 'tidyLive').mockResolvedValue({
		proposal: options.found ?? proposal(),
		cost_usd: 0.0019,
		runs_left: (options.runsLeft ?? 3) - 1
	});
	const plainRead = vi
		.spyOn(knowledgeApi, 'tidy')
		.mockRejectedValue(new Error('the plain read is not used here'));
	const apply = vi.spyOn(knowledgeApi, 'applyTidy').mockResolvedValue(applied());
	const undo = vi.spyOn(knowledgeApi, 'undoTidy').mockResolvedValue({
		undone: true,
		unmerged: 2,
		unfiled: 2,
		renamed_back: 0,
		restored: 0,
		problems: []
	});
	const success = vi.spyOn(toastService, 'success').mockReturnValue('t-o-a-s-t');
	const failure = vi.spyOn(toastService, 'error').mockReturnValue('t-o-a-s-t');
	const onClose = vi.fn();
	const onDone = vi.fn();
	render(KnowledgeTidyDialog, { entity: { id: 'mc', name: 'Marine Corps' }, onClose, onDone });
	return { status, tidy, plainRead, apply, undo, success, failure, onClose, onDone };
}

async function startReview() {
	const start = screen.getByRole('button', { name: 'Start' });
	await waitFor(() => expect(start).not.toBeDisabled());
	await fireEvent.click(start);
	return screen.findByRole('button', { name: /^Apply / });
}

it('says what it costs and how many are left today, and reads nothing until Start', async () => {
	const { status, tidy } = open();
	expect(screen.getByRole('heading', { name: 'Tidy up around Marine Corps' })).toBeTruthy();
	expect(await screen.findByText('3 of 5')).toBeTruthy();
	expect(screen.getByText(/left today/)).toBeTruthy();
	expect(screen.getByText('$0.002')).toBeTruthy();
	expect(screen.getByText(/a fraction\s+of a cent/)).toBeTruthy();
	expect(screen.getByText(/is saved as an organization/)).toBeTruthy();
	expect(screen.getByText('Parts of it: teams, branches, programs, courses')).toBeTruthy();
	expect(screen.getByText(/It does not look at people/)).toBeTruthy();
	expect(screen.getByText(/nothing changes\s+until you press Apply/)).toBeTruthy();
	expect(status).toHaveBeenCalledExactlyOnceWith('mc');
	expect(screen.getByRole('button', { name: 'Start' })).not.toBeDisabled();
	expect(tidy).not.toHaveBeenCalled();
});

it('turns Start off when today has none left', async () => {
	const { tidy } = open({ runsLeft: 0 });
	expect(await screen.findByText(/They come\s+back tomorrow/)).toBeTruthy();
	const start = screen.getByRole('button', { name: 'Start' });
	expect(start).toBeDisabled();
	await fireEvent.click(start);
	expect(tidy).not.toHaveBeenCalled();
});

it('still lets you start when the count for today cannot be read', async () => {
	const { tidy } = open({ statusFails: true });
	const start = screen.getByRole('button', { name: 'Start' });
	await waitFor(() => expect(start).not.toBeDisabled());
	expect(screen.queryByText(/left today/)).toBeNull();
	expect(screen.getByText('It uses AI and costs a fraction of a cent.')).toBeTruthy();
	await fireEvent.click(start);
	await screen.findByRole('button', { name: /^Apply / });
	expect(tidy).toHaveBeenCalledTimes(1);
});

it('reads once on Start and shows every group, with names and hides unticked', async () => {
	const { tidy } = open();
	const applyButton = await startReview();
	expect(tidy).toHaveBeenCalledTimes(1);
	expect(tidy.mock.calls[0]![0]).toBe('mc');

	expect(screen.getByRole('heading', { name: 'Same thing: make these one card' })).toBeTruthy();
	expect(screen.getByRole('heading', { name: 'File under it' })).toBeTruthy();
	expect(screen.getByRole('heading', { name: 'Clearer names' })).toBeTruthy();
	expect(screen.getByRole('heading', { name: 'Not a real organization? Hide' })).toBeTruthy();
	expect(screen.getByRole('heading', { name: 'Not sure: your call' })).toBeTruthy();

	// Merges and filings start ticked.
	expect(screen.getByRole('checkbox', { name: /Merge 3 cards into one/ })).toBeChecked();
	expect(screen.getByRole('checkbox', { name: 'Merge USMC in' })).toBeChecked();
	expect(screen.getByRole('checkbox', { name: 'File MARSOC under Marine Corps' })).toBeChecked();
	expect(screen.getByRole('checkbox', { name: 'File SOI under Marine Corps' })).toBeChecked();
	// Guesses start unticked.
	expect(screen.getByRole('checkbox', { name: 'Rename SOI' })).not.toBeChecked();
	expect(screen.getByRole('checkbox', { name: 'Hide Battalion' })).not.toBeChecked();
	expect(screen.getByRole('textbox', { name: 'New name for SOI' })).toHaveValue(
		'School of Infantry (SOI)'
	);
	expect(screen.getByRole('button', { name: 'Leave it' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	expect(screen.getByRole('button', { name: 'File under Marine Corps' })).toHaveAttribute(
		'aria-pressed',
		'false'
	);

	// The name picker offers every name, with the kept card's own pressed.
	const names = within(screen.getByRole('group', { name: 'Name for the merged card' }));
	expect(names.getByRole('button', { name: /^Marine Corps/ })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	expect(names.getByRole('button', { name: /^USMC/ }).textContent).toContain(
		'5 records · 3 people'
	);

	// Evidence: a line from the records when there is one, else the reason.
	expect(screen.getByText(/held a first sergeant leadership post at MARSOC/)).toBeTruthy();
	expect(screen.getByText('training school')).toBeTruthy();
	expect(
		screen.getByText(
			'40 others share a record or a name word and are not related (Vercel, Reddit, Uber…). Left alone. 4 already filed under it.'
		)
	).toBeTruthy();

	// 2 merged + 2 filed.
	expect(applyButton.textContent).toContain('Apply 4 changes');
	expect(screen.getByText('One Undo puts the whole batch back.')).toBeTruthy();
	const after = within(screen.getByRole('complementary', { name: 'After you apply' }));
	expect(after.getByText('Also known as: USMC, US Marine Corps')).toBeTruthy();
	expect(after.getByText('MARSOC')).toBeTruthy();
});

it('lowers the number on Apply when a filing is unticked', async () => {
	open();
	const applyButton = await startReview();
	expect(applyButton.textContent).toContain('Apply 4 changes');
	await fireEvent.click(screen.getByRole('checkbox', { name: 'File SOI under Marine Corps' }));
	expect(applyButton.textContent).toContain('Apply 3 changes');
	const after = within(screen.getByRole('complementary', { name: 'After you apply' }));
	expect(after.queryByText('SOI')).toBeNull();
	// Nothing ticked: nothing to apply.
	await fireEvent.click(screen.getByRole('checkbox', { name: 'File MARSOC under Marine Corps' }));
	await fireEvent.click(screen.getByRole('checkbox', { name: /Merge 3 cards into one/ }));
	expect(applyButton.textContent).toContain('Apply 0 changes');
	expect(applyButton).toBeDisabled();
});

it('sends what is ticked, closes, and offers one Undo for the batch', async () => {
	const { apply, undo, success, onClose, onDone } = open();
	await startReview();
	await fireEvent.click(screen.getByRole('checkbox', { name: 'Merge US Marine Corps in' }));
	await fireEvent.click(
		within(screen.getByRole('group', { name: 'Name for the merged card' })).getByRole(
			'button',
			{
				name: /^USMC/
			}
		)
	);
	// The filing now reads under the name just picked for the merged card.
	await fireEvent.click(screen.getByRole('checkbox', { name: 'File MARSOC under USMC' }));
	await fireEvent.input(screen.getByRole('textbox', { name: 'New name for SOI' }), {
		target: { value: 'School of Infantry' }
	});
	// Typing a name ticks its row.
	expect(screen.getByRole('checkbox', { name: 'Rename SOI' })).toBeChecked();
	await fireEvent.click(screen.getByRole('checkbox', { name: 'Hide Battalion' }));
	await fireEvent.click(screen.getByRole('button', { name: 'File under Marine Corps' }));
	// 1 merged + its name, 2 filed, 1 renamed, 1 hidden.
	await fireEvent.click(screen.getByRole('button', { name: 'Apply 6 changes' }));

	await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
	expect(apply).toHaveBeenCalledExactlyOnceWith({
		entity_id: 'mc',
		merges: [{ keep_id: 'mc', ids: ['usmc'], name: 'USMC' }],
		file: [
			{ id: 'soi', parent_id: 'mc' },
			{ id: 'contract', parent_id: 'mc' }
		],
		rename: [{ id: 'soi', name: 'School of Infantry' }],
		hide: ['bn']
	});
	expect(onDone).toHaveBeenCalledExactlyOnceWith(applied());
	expect(success).toHaveBeenCalledExactlyOnceWith(
		'Tidied up: 2 merged, 2 filed.',
		expect.objectContaining({ duration: 15000 })
	);

	// Undo puts the batch back and tells the parent again.
	success.mock.calls[0]![1]!.action!.onClick();
	await waitFor(() => expect(undo).toHaveBeenCalledExactlyOnceWith('batch-1'));
	await waitFor(() => expect(success).toHaveBeenLastCalledWith('Tidy-up undone'));
	expect(onDone).toHaveBeenCalledTimes(2);
});

it('files a row offered for hiding under the entry instead', async () => {
	const { apply } = open();
	await startReview();
	await fireEvent.click(
		screen.getByRole('button', { name: 'File Battalion under Marine Corps instead' })
	);
	expect(screen.getByText('Stays its own card, filed under Marine Corps.')).toBeTruthy();
	expect(screen.getByRole('checkbox', { name: 'Hide Battalion' })).not.toBeChecked();
	await fireEvent.click(screen.getByRole('button', { name: /^Apply / }));
	await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
	const sent = apply.mock.calls[0]![0] as { file: unknown[]; hide: string[] };
	expect(sent.file).toContainEqual({ id: 'bn', parent_id: 'mc' });
	expect(sent.hide).toEqual([]);
});

it('says so in the toast when the batch cannot be undone', async () => {
	const { apply, success } = open();
	apply.mockResolvedValue(applied({ batch_id: null, undoable: false, renamed: 1, hidden: 1 }));
	await fireEvent.click(await startReview());
	await waitFor(() => expect(success).toHaveBeenCalledTimes(1));
	expect(success.mock.calls[0]![0]).toBe(
		'Tidied up: 2 merged, 2 filed, 1 renamed, 1 hidden. Undo is not available for this one yet.'
	);
	expect(success.mock.calls[0]![1]?.action).toBeUndefined();
});

it('stays open and lists what could not be done', async () => {
	const { apply, undo, success, failure, onClose, onDone } = open();
	const done = applied({
		filed: 1,
		problems: ['"SOI" was not filed: that would make a loop.', '"USMC" is a shared entry.']
	});
	apply.mockResolvedValue(done);
	await fireEvent.click(await startReview());

	expect(await screen.findByRole('heading', { name: 'Done, with a few left over' })).toBeTruthy();
	expect(screen.getByText('Done: 2 merged, 1 filed.')).toBeTruthy();
	const problems = within(screen.getByRole('list', { name: 'What could not be done' }));
	expect(problems.getAllByRole('listitem').map((item) => item.textContent?.trim())).toEqual([
		'"SOI" was not filed: that would make a loop.',
		'"USMC" is a shared entry.'
	]);
	expect(onDone).toHaveBeenCalledExactlyOnceWith(done);
	expect(onClose).not.toHaveBeenCalled();
	expect(success).not.toHaveBeenCalled();

	// "Undo all" puts back what did apply, reports a leftover, and closes.
	undo.mockResolvedValue({
		undone: true,
		unmerged: 2,
		unfiled: 1,
		renamed_back: 0,
		restored: 0,
		problems: ['"USMC" could not be split off again.']
	});
	await fireEvent.click(screen.getByRole('button', { name: 'Undo all' }));
	await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
	expect(undo).toHaveBeenCalledExactlyOnceWith('batch-1');
	expect(failure).toHaveBeenCalledExactlyOnceWith('"USMC" could not be split off again.');
	expect(onDone).toHaveBeenCalledTimes(2);
});

it('shows why the read failed, that nothing changed, and what trying again costs', async () => {
	const { tidy } = open();
	tidy.mockRejectedValueOnce(new Error('The AI did not answer in time.'));
	const start = screen.getByRole('button', { name: 'Start' });
	await waitFor(() => expect(start).not.toBeDisabled());
	await fireEvent.click(start);
	expect((await screen.findByRole('alert')).textContent).toContain(
		'The AI did not answer in time.'
	);
	expect(screen.getByText('Nothing was changed.')).toBeTruthy();
	expect(screen.getByText('$0.002')).toBeTruthy();
	const again = screen.getByRole('button', { name: 'Try again' });
	await waitFor(() => expect(again).not.toBeDisabled());
	await fireEvent.click(again);
	await screen.findByRole('button', { name: /^Apply / });
	expect(tidy).toHaveBeenCalledTimes(2);
});

it('cancels a read in flight and goes back to the start', async () => {
	const { tidy } = open();
	let signal: AbortSignal | undefined;
	tidy.mockImplementation((_id, _onProgress, given) => {
		signal = given;
		return new Promise(() => {});
	});
	const start = screen.getByRole('button', { name: 'Start' });
	await waitFor(() => expect(start).not.toBeDisabled());
	await fireEvent.click(start);
	// Nothing heard yet: the wait opens on one working row, with the clock running.
	const first = (await screen.findByText('Looking through your organizations…')).closest('li');
	expect(first).toHaveAttribute('data-state', 'active');
	expect(screen.getByText(/Usually about 20 seconds\./)).toBeTruthy();
	expect(screen.getByText('0 s')).toBeTruthy();
	await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
	expect(signal?.aborted).toBe(true);
	expect(await screen.findByRole('button', { name: 'Start' })).toBeTruthy();
});

it('says there is nothing to tidy when nothing was found', async () => {
	const found: TidyProposal = {
		...proposal(),
		merges: [],
		file: [],
		rename: [],
		hide: [],
		unsure: [],
		already_filed: 0
	};
	const { onClose } = open({ found });
	const start = screen.getByRole('button', { name: 'Start' });
	await waitFor(() => expect(start).not.toBeDisabled());
	await fireEvent.click(start);
	expect(
		await screen.findByText(
			'Nothing to tidy here. 63 entries looked at and none belong with it.'
		)
	).toBeTruthy();
	expect(screen.queryByRole('button', { name: /^Apply / })).toBeNull();
	await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
	expect(onClose).toHaveBeenCalledTimes(1);
});

it('shows each step of the run as it happens, and keeps the trail on the review', async () => {
	const { tidy, plainRead } = open();
	const heard: TidyProgress[] = [
		{
			step: 'scan',
			organizations: 1145,
			found: 32,
			by_name: 10,
			by_filing: 4,
			by_records: 18,
			by_people: 0
		},
		{ step: 'gather', state: 'start', names: 1145 }
	];
	let tell: (progress: TidyProgress) => void = () => {};
	let finish: () => void = () => {};
	tidy.mockImplementation((_id, onProgress) => {
		tell = onProgress;
		for (const progress of heard) onProgress(progress);
		return new Promise((resolve) => {
			finish = () => resolve({ proposal: proposal(), cost_usd: 0.0019, runs_left: 2 });
		});
	});
	const start = screen.getByRole('button', { name: 'Start' });
	await waitFor(() => expect(start).not.toBeDisabled());
	await fireEvent.click(start);

	// Two rows: the free scan is done, the AI read is under way.
	const live = within(await screen.findByRole('list', { name: 'What the tidy-up is doing' }));
	expect(live.getAllByRole('listitem').map((row) => row.getAttribute('data-state'))).toEqual([
		'done',
		'active'
	]);
	const scan = live.getByText('Looked through your 1,145 organizations').closest('li')!;
	expect(scan).toHaveAttribute('data-state', 'done');
	expect(within(scan).getByText('free')).toBeTruthy();
	expect(
		within(scan).getByText(
			'Found 32 that share a name, a record or a person with it: 10 by name · 4 already filed under it · 18 in the same records'
		)
	).toBeTruthy();
	const reading = live.getByText('AI is reading your list of names…').closest('li')!;
	expect(reading).toHaveAttribute('data-state', 'active');
	expect(screen.getByRole('list', { name: 'What the tidy-up is doing' })).toHaveAttribute(
		'aria-live',
		'polite'
	);
	expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
	expect(screen.queryByRole('button', { name: /^Apply / })).toBeNull();

	// The next step lands on the same row, and the candidates being sorted show as chips.
	tell({
		step: 'gather',
		state: 'done',
		picked: [{ name: 'USMC', relation: 'same' }],
		added: 1
	});
	tell({ step: 'sort', state: 'start', candidates: 65, names: ['MARSOC', 'SOI'] });
	expect(await live.findByText('AI is sorting 65 candidates…')).toBeTruthy();
	expect(live.getByText('AI read your list of names').closest('li')).toHaveAttribute(
		'data-state',
		'done'
	);
	expect(live.getByText('USMC · same thing')).toBeTruthy();
	expect(live.getByText('MARSOC')).toBeTruthy();
	expect(live.getByText('and 63 more')).toBeTruthy();

	finish();
	await screen.findByRole('button', { name: /^Apply / });
	expect(tidy).toHaveBeenCalledTimes(1);
	expect(plainRead).not.toHaveBeenCalled();
	expect(screen.queryByRole('list', { name: 'What the tidy-up is doing' })).toBeNull();

	// Collapsed to one line above the list; opening it shows the finished steps.
	const summary = screen.getByRole('button', {
		name: 'How this was found: looked through 1,145 organizations, AI read the names, sorted 65 candidates'
	});
	expect(summary).toHaveAttribute('aria-expanded', 'false');
	expect(screen.queryByRole('list', { name: 'What the tidy-up did' })).toBeNull();
	await fireEvent.click(summary);
	expect(summary).toHaveAttribute('aria-expanded', 'true');
	const trail = within(screen.getByRole('list', { name: 'What the tidy-up did' }));
	expect(
		trail
			.getAllByRole('listitem')
			.filter((row) => row.hasAttribute('data-state'))
			.map((row) => row.getAttribute('data-state'))
	).toEqual(['done', 'done', 'done']);
	expect(trail.getByText('Sorted 65 candidates')).toBeTruthy();
	// The review list is still there under it.
	expect(screen.getByRole('checkbox', { name: 'File MARSOC under Marine Corps' })).toBeChecked();
});

it('has no "How this was found" line when the run reported no steps', async () => {
	open();
	await startReview();
	expect(screen.queryByRole('button', { name: /^How this was found/ })).toBeNull();
});

const HOLLAND = {
	org_id: 'holland',
	org_name: 'Holland',
	people: [
		{ id: 'steve', name: 'Steve Holland', rule: 'name_word' as const, shared_records: 2 }
	]
};

function openHolland() {
	vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
	vi.spyOn(knowledgeApi, 'tidyStatus').mockResolvedValue({
		runs_left: 3,
		daily_runs: 5,
		estimate_usd: 0.002,
		wrong_kind: HOLLAND
	});
	const tidy = vi.spyOn(knowledgeApi, 'tidyLive');
	const update = vi.spyOn(knowledgeApi, 'update').mockResolvedValue({ ok: true });
	const merge = vi.spyOn(knowledgeApi, 'merge').mockResolvedValue({});
	const different = vi.spyOn(knowledgeApi, 'markDifferent').mockResolvedValue({ ok: true });
	vi.spyOn(toastService, 'success').mockReturnValue('t-o-a-s-t');
	const onClose = vi.fn();
	const onMergedInto = vi.fn();
	render(KnowledgeTidyDialog, {
		entity: { id: 'holland', name: 'Holland' },
		onClose,
		onMergedInto
	});
	return { tidy, update, merge, different, onClose, onMergedInto };
}

it('says nothing about people when the organization looks like no one you have', async () => {
	open();
	await screen.findByText('3 of 5');
	expect(screen.queryByText(/might be a person/)).toBeNull();
});

it('offers to make a look-alike person of it and merge, before anything is paid for', async () => {
	const { tidy, update, merge, onClose, onMergedInto } = openHolland();
	expect(await screen.findByText(/might be a person, not an organization/)).toBeTruthy();
	expect(screen.getByText('Named together in 2 of your records')).toBeTruthy();
	await fireEvent.click(
		screen.getByRole('button', { name: 'Make it a person and merge into Steve Holland' })
	);
	await waitFor(() => expect(onMergedInto).toHaveBeenCalledWith('steve'));
	expect(update).toHaveBeenCalledExactlyOnceWith('holland', { kind: 'person' });
	expect(merge).toHaveBeenCalledExactlyOnceWith('steve', 'holland');
	expect(onClose).toHaveBeenCalled();
	expect(tidy).not.toHaveBeenCalled();
});

it('"It\'s an organization" remembers the answer and leaves the tidy-up ready', async () => {
	const { different, onClose } = openHolland();
	await fireEvent.click(await screen.findByRole('button', { name: "It's an organization" }));
	await waitFor(() => expect(screen.queryByText(/might be a person/)).toBeNull());
	expect(different).toHaveBeenCalledExactlyOnceWith(['holland', 'steve']);
	expect(onClose).not.toHaveBeenCalled();
	expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy();
});

it('says so plainly when it became a person but the merge was refused', async () => {
	const { merge, onClose, onMergedInto } = openHolland();
	merge.mockRejectedValue(new Error('"Holland" sits under "Steve Holland".'));
	await fireEvent.click(
		await screen.findByRole('button', { name: 'Make it a person and merge into Steve Holland' })
	);
	expect(await screen.findByText(/is a person now, but the merge did not go through/)).toBeTruthy();
	expect(screen.getByRole('button', { name: "It's an organization" })).toBeDisabled();
	expect(onMergedInto).not.toHaveBeenCalled();
	expect(onClose).not.toHaveBeenCalled();
});
