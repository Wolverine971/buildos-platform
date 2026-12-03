// apps/web/src/lib/components/knowledge/KnowledgeAddLink.test.ts
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, expect, it, vi } from 'vitest';
import KnowledgeAddLink from './KnowledgeAddLink.svelte';
import { knowledgeApi, type KnowledgeListResult } from './knowledge-client';
import { toastService } from '$lib/stores/toast.store';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

function listOf(...rows: Array<[id: string, name: string]>): KnowledgeListResult {
	return {
		entities: rows.map(([id, name]) => ({
			id,
			name,
			kind: 'org' as const,
			summary: null,
			scope: 'private' as const,
			is_self: false,
			image_url: null,
			updated_at: '2026-12-01T12:00:00Z'
		})),
		total: rows.length,
		counts: {},
		known_count: 0
	};
}

const recon = { id: 'recon', name: 'Recon', kind: 'org' as const };

function open(
	props: Partial<{
		entity: { id: string; name: string; kind: 'org' | 'person' | 'place' };
		mode: 'part_of' | 'member_of';
	}> = {}
) {
	const onSaved = vi.fn();
	const onCancel = vi.fn();
	render(KnowledgeAddLink, { entity: recon, mode: 'part_of', onSaved, onCancel, ...props });
	return { onSaved, onCancel };
}

async function type(text: string) {
	const box = screen.getByRole('combobox');
	await fireEvent.input(box, { target: { value: text } });
	return box;
}

async function pickAndSave(option: string) {
	await fireEvent.click(await screen.findByRole('option', { name: option }));
	await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
}

it('loads matches as you type and never offers the entry itself', async () => {
	const list = vi
		.spyOn(knowledgeApi, 'list')
		.mockResolvedValue(listOf(['recon', 'Recon'], ['mcr', 'Marine Corps Recon']));
	open();
	expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
	await type('Recon');
	await screen.findByRole('option', { name: 'Marine Corps Recon' });
	expect(list).toHaveBeenCalledExactlyOnceWith({
		q: 'Recon',
		kind: 'org',
		view: 'all',
		limit: 8
	});
	// Its own name is taken, so it is offered neither as a match nor as a new entry.
	expect(screen.getAllByRole('option')).toHaveLength(1);
});

it('files the entry under a picked match, with an Undo that takes it back', async () => {
	vi.spyOn(knowledgeApi, 'list').mockResolvedValue(listOf(['mc', 'Marine Corps']));
	const add = vi.spyOn(knowledgeApi, 'addFacts').mockResolvedValue({
		facts: { added: 1, existing: 0 },
		links: [{ predicate: 'part_of', object_id: 'mc', fact_id: 'f1' }]
	});
	const update = vi.spyOn(knowledgeApi, 'update').mockResolvedValue({ ok: true });
	const remove = vi.spyOn(knowledgeApi, 'deleteFact').mockResolvedValue({ ok: true });
	const success = vi.spyOn(toastService, 'success').mockReturnValue('t-o-a-s-t');
	const { onSaved } = open();
	await type('Marine');
	await pickAndSave('Marine Corps');
	await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
	expect(add).toHaveBeenCalledExactlyOnceWith('recon', [
		{ predicate: 'part_of', object_id: 'mc' }
	]);
	// The one it is filed under is kept on the list.
	expect(update).toHaveBeenCalledExactlyOnceWith('mc', { circle: 'inner' });
	expect(success).toHaveBeenCalledExactlyOnceWith(
		'Filed "Recon" under "Marine Corps"',
		expect.objectContaining({ duration: 8000 })
	);
	success.mock.calls[0]![1]!.action!.onClick();
	await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
	expect(remove).toHaveBeenCalledExactlyOnceWith('f1');
});

it('creates a new entry from the Create row', async () => {
	vi.spyOn(knowledgeApi, 'list').mockResolvedValue(listOf(['mc', 'Marine Corps']));
	const add = vi.spyOn(knowledgeApi, 'addFacts').mockResolvedValue({
		facts: { added: 1, existing: 0 },
		links: [{ predicate: 'part_of', object_id: 'new', fact_id: 'f2' }]
	});
	vi.spyOn(knowledgeApi, 'update').mockResolvedValue({ ok: true });
	vi.spyOn(toastService, 'success').mockReturnValue('t-o-a-s-t');
	const { onSaved } = open();
	await type('Force Recon');
	await pickAndSave('Create "Force Recon"');
	await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
	expect(add).toHaveBeenCalledExactlyOnceWith('recon', [
		{ predicate: 'part_of', object_new: { kind: 'org', name: 'Force Recon' } }
	]);
});

it('does not offer Create when a match already has that exact name', async () => {
	vi.spyOn(knowledgeApi, 'list').mockResolvedValue(listOf(['mc', 'Marine Corps']));
	open();
	await type('marine corps');
	await screen.findByRole('option', { name: 'Marine Corps' });
	expect(screen.getAllByRole('option')).toHaveLength(1);
});

it('moves with the arrow keys, picks with Enter and cancels with Escape', async () => {
	vi.spyOn(knowledgeApi, 'list').mockResolvedValue(
		listOf(['mc', 'Marine Corps'], ['mcu', 'Marine Corps University'])
	);
	const { onCancel } = open();
	const box = await type('Marine');
	await screen.findByRole('option', { name: 'Marine Corps' });
	await fireEvent.keyDown(box, { key: 'ArrowDown' });
	expect(screen.getByRole('option', { name: 'Marine Corps University' })).toHaveAttribute(
		'aria-selected',
		'true'
	);
	await fireEvent.keyDown(box, { key: 'Enter' });
	expect(box).toHaveValue('Marine Corps University');
	expect(screen.queryByRole('option')).toBeNull();
	expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled();
	await fireEvent.keyDown(box, { key: 'Escape' });
	expect(onCancel).toHaveBeenCalledTimes(1);
});

it('shows why a save was refused and stays open', async () => {
	const message =
		'"BRC" already sits under "Marine Corps", so "Marine Corps" can\'t be filed under it.';
	vi.spyOn(knowledgeApi, 'list').mockResolvedValue(listOf(['brc', 'BRC']));
	vi.spyOn(knowledgeApi, 'addFacts').mockRejectedValue(new Error(message));
	const success = vi.spyOn(toastService, 'success').mockReturnValue('t-o-a-s-t');
	const { onSaved } = open({ entity: { id: 'mc', name: 'Marine Corps', kind: 'org' } });
	await type('BRC');
	await pickAndSave('BRC');
	expect((await screen.findByRole('alert')).textContent).toBe(message);
	expect(onSaved).not.toHaveBeenCalled();
	expect(success).not.toHaveBeenCalled();
	expect(screen.getByRole('button', { name: 'Save' })).not.toBeDisabled();
});

it('says so when the entry was already filed there, with no Undo', async () => {
	vi.spyOn(knowledgeApi, 'list').mockResolvedValue(listOf(['mc', 'Marine Corps']));
	vi.spyOn(knowledgeApi, 'addFacts').mockResolvedValue({ facts: { added: 0, existing: 1 } });
	const update = vi.spyOn(knowledgeApi, 'update').mockResolvedValue({ ok: true });
	const info = vi.spyOn(toastService, 'info').mockReturnValue('t-o-a-s-t');
	const { onSaved } = open();
	await type('Marine');
	await pickAndSave('Marine Corps');
	await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
	expect(info).toHaveBeenCalledExactlyOnceWith('"Recon" is already filed under "Marine Corps"');
	expect(update).not.toHaveBeenCalled();
});

it('sends the role and years for "was part of", and searches organizations', async () => {
	const list = vi.spyOn(knowledgeApi, 'list').mockResolvedValue(listOf(['mc', 'Marine Corps']));
	const add = vi.spyOn(knowledgeApi, 'addFacts').mockResolvedValue({
		facts: { added: 1, existing: 0 },
		links: [{ predicate: 'member_of', object_id: 'mc', fact_id: 'f3' }]
	});
	const update = vi.spyOn(knowledgeApi, 'update').mockResolvedValue({ ok: true });
	const success = vi.spyOn(toastService, 'success').mockReturnValue('t-o-a-s-t');
	const { onSaved } = open({
		entity: { id: 'sam', name: 'Sam', kind: 'person' },
		mode: 'member_of'
	});
	await type('Marine');
	await fireEvent.click(await screen.findByRole('option', { name: 'Marine Corps' }));
	expect(list).toHaveBeenCalledWith({ q: 'Marine', kind: 'org', view: 'all', limit: 8 });

	// A year that is not 4 digits is caught before anything is sent.
	await fireEvent.input(screen.getByLabelText('From (year)'), { target: { value: '20' } });
	await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
	expect((await screen.findByRole('alert')).textContent).toContain('4 digits');
	expect(add).not.toHaveBeenCalled();

	await fireEvent.input(screen.getByLabelText('From (year)'), { target: { value: '2010' } });
	await fireEvent.input(screen.getByLabelText('To (year)'), { target: { value: '2014' } });
	await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
	await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
	expect(add).toHaveBeenCalledExactlyOnceWith('sam', [
		{ predicate: 'member_of', object_id: 'mc', qualifiers: { start: '2010', end: '2014' } }
	]);
	expect(success).toHaveBeenCalledExactlyOnceWith(
		'"Sam" was part of "Marine Corps"',
		expect.anything()
	);
	// Only filing marks the other entry as kept.
	expect(update).not.toHaveBeenCalled();
});
