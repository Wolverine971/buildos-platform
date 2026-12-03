// apps/web/src/lib/components/knowledge/KnowledgeMergeDialog.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, expect, it, vi } from 'vitest';
import KnowledgeMergeDialog from './KnowledgeMergeDialog.svelte';
import { knowledgeApi, type KnowledgeMergeEntry } from './knowledge-client';
import { toastService } from '$lib/stores/toast.store';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

function person(id: string, name: string, source_count: number): KnowledgeMergeEntry {
	return {
		id,
		name,
		source_count,
		kind: 'person',
		scope: 'private',
		summary: null,
		is_self: false,
		image_url: null,
		created_at: '2026-11-01T12:00:00Z',
		created_via: 'import',
		circle: null,
		mergeable: true,
		facts: 1,
		links: 0,
		mentions: 0,
		details: []
	};
}

function org(id: string, name: string): KnowledgeMergeEntry {
	return { ...person(id, name, 0), kind: 'org' };
}

/** Open the dialog on two entries, keeping the first. */
function openPair(entries: KnowledgeMergeEntry[], onDifferent?: () => Promise<void>) {
	vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
	vi.spyOn(knowledgeApi, 'mergePreview').mockResolvedValue({
		entries,
		suggested_keep: entries[0]!.id,
		different_pairs: [],
		evidence: { same: [], different: [] }
	});
	const merge = vi.spyOn(knowledgeApi, 'mergeMany');
	const onClose = vi.fn();
	const onMerged = vi.fn();
	render(KnowledgeMergeDialog, {
		ids: entries.map((entry) => entry.id),
		onClose,
		onMerged,
		onDifferent
	});
	return { merge, onClose, onMerged };
}

it('lets the owner merge a subset while keeping a rejected pair apart', async () => {
	vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
	const entries = [person('a', 'Alex', 2), person('b', 'Alex Kim', 1), person('c', 'Alex K', 0)];
	vi.spyOn(knowledgeApi, 'mergePreview').mockResolvedValue({
		entries,
		suggested_keep: 'a',
		different_pairs: [{ a: 'b', b: 'c' }],
		evidence: { same: [], different: [] }
	});
	const merge = vi.spyOn(knowledgeApi, 'mergeMany').mockResolvedValue({
		kept: 'a',
		merged: ['c'],
		failed: []
	});
	const onMerged = vi.fn();
	render(KnowledgeMergeDialog, { ids: ['a', 'b', 'c'], onClose: vi.fn(), onMerged });
	const b = await screen.findByRole('checkbox', { name: 'Include Alex Kim in the merge' });
	const c = screen.getByRole('checkbox', { name: 'Include Alex K in the merge' });
	expect(screen.getByText(/2 cited sources/)).toBeTruthy();
	expect(screen.getByText(/0 cited sources/)).toBeTruthy();
	expect(screen.getByRole('button', { name: 'Merge' })).toBeDisabled();
	await fireEvent.click(b);
	expect(c).toBeDisabled();
	await fireEvent.click(screen.getByRole('radio', { name: 'Keep Alex K' }));
	expect(b).toBeDisabled();
	expect(b).not.toBeChecked();
	// Keeping the original again allows the other compatible subset.
	await fireEvent.click(screen.getByRole('radio', { name: 'Keep Alex' }));
	expect(screen.getByRole('checkbox', { name: 'Include Alex K in the merge' })).toBeChecked();
	await fireEvent.click(screen.getByRole('button', { name: 'Merge 2 into one' }));
	await waitFor(() => expect(onMerged).toHaveBeenCalled());
	expect(merge).toHaveBeenCalledExactlyOnceWith('a', ['c']);
});

it('offers to file one organization under the other, and not for people', async () => {
	openPair([org('a', 'Marine Corps'), org('b', 'Recon')]);
	expect(
		await screen.findByRole('button', { name: 'File Recon under Marine Corps' })
	).not.toBeDisabled();
	expect(screen.getByText('Not the same, but connected?')).toBeTruthy();
	// Merging is still on offer, unchanged.
	expect(screen.getByRole('button', { name: 'Merge 2 into one' })).not.toBeDisabled();
	cleanup();

	openPair([person('a', 'Alex', 1), person('b', 'Alex Kim', 0)]);
	await screen.findByRole('button', { name: 'Merge 2 into one' });
	expect(screen.queryByText('Not the same, but connected?')).toBeNull();
	expect(screen.queryByRole('button', { name: /^File / })).toBeNull();
});

it('files under the kept one without merging, and keeps the two apart', async () => {
	const { merge, onClose, onMerged } = openPair([org('a', 'Marine Corps'), org('b', 'Recon')]);
	const add = vi.spyOn(knowledgeApi, 'addFacts').mockResolvedValue({
		facts: { added: 1, existing: 0 },
		links: [{ predicate: 'part_of', object_id: 'a', fact_id: 'f1' }]
	});
	const update = vi.spyOn(knowledgeApi, 'update').mockResolvedValue({ ok: true });
	const apart = vi.spyOn(knowledgeApi, 'markDifferent').mockResolvedValue({ ok: true });
	const remove = vi.spyOn(knowledgeApi, 'deleteFact').mockResolvedValue({ ok: true });
	const success = vi.spyOn(toastService, 'success').mockReturnValue('t-o-a-s-t');
	await fireEvent.click(
		await screen.findByRole('button', { name: 'File Recon under Marine Corps' })
	);
	await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
	expect(add).toHaveBeenCalledExactlyOnceWith('b', [{ predicate: 'part_of', object_id: 'a' }]);
	expect(update).toHaveBeenCalledExactlyOnceWith('a', { circle: 'inner' });
	expect(apart).toHaveBeenCalledExactlyOnceWith(['a', 'b']);
	expect(merge).not.toHaveBeenCalled();
	expect(onMerged).not.toHaveBeenCalled();
	expect(success).toHaveBeenCalledExactlyOnceWith(
		'Filed "Recon" under "Marine Corps"',
		expect.objectContaining({ duration: 8000 })
	);
	// Undo takes back the link that was made.
	success.mock.calls[0]![1]!.action!.onClick();
	await waitFor(() => expect(remove).toHaveBeenCalledExactlyOnceWith('f1'));
});

it("answers the review's own question instead when it was opened from the review", async () => {
	const onDifferent = vi.fn().mockResolvedValue(undefined);
	const { merge, onClose } = openPair([org('a', 'Marine Corps'), org('b', 'Recon')], onDifferent);
	vi.spyOn(knowledgeApi, 'addFacts').mockResolvedValue({
		facts: { added: 1, existing: 0 },
		links: [{ predicate: 'part_of', object_id: 'a', fact_id: 'f1' }]
	});
	vi.spyOn(knowledgeApi, 'update').mockResolvedValue({ ok: true });
	const apart = vi.spyOn(knowledgeApi, 'markDifferent').mockResolvedValue({ ok: true });
	vi.spyOn(toastService, 'success').mockReturnValue('t-o-a-s-t');
	await fireEvent.click(
		await screen.findByRole('button', { name: 'File Recon under Marine Corps' })
	);
	await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
	expect(onDifferent).toHaveBeenCalledTimes(1);
	expect(apart).not.toHaveBeenCalled();
	expect(merge).not.toHaveBeenCalled();
});

it('shows why filing was refused and stays open', async () => {
	const message =
		'"Marine Corps" already sits under "Recon", so "Recon" can\'t be filed under it.';
	const { merge, onClose } = openPair([org('a', 'Marine Corps'), org('b', 'Recon')]);
	vi.spyOn(knowledgeApi, 'addFacts').mockRejectedValue(new Error(message));
	const update = vi.spyOn(knowledgeApi, 'update').mockResolvedValue({ ok: true });
	const apart = vi.spyOn(knowledgeApi, 'markDifferent').mockResolvedValue({ ok: true });
	const file = await screen.findByRole('button', { name: 'File Recon under Marine Corps' });
	await fireEvent.click(file);
	expect((await screen.findByRole('alert')).textContent).toBe(message);
	expect(onClose).not.toHaveBeenCalled();
	expect(update).not.toHaveBeenCalled();
	expect(apart).not.toHaveBeenCalled();
	expect(merge).not.toHaveBeenCalled();
	// Still open, and the action can be tried again.
	expect(file).not.toBeDisabled();
});
