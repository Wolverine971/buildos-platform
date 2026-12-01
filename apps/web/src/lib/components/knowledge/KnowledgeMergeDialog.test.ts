// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, expect, it, vi } from 'vitest';
import KnowledgeMergeDialog from './KnowledgeMergeDialog.svelte';
import { knowledgeApi, type KnowledgeMergeEntry } from './knowledge-client';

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
