// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import KnowledgeNameMentions from './KnowledgeNameMentions.svelte';
import { knowledgeApi, type KnowledgeNameMention } from './knowledge-client';

const mention: KnowledgeNameMention = {
	id: 'mention',
	name: 'Alex',
	kind: 'person',
	quote: 'Alex will deliver the drawings.',
	record_kind: 'document',
	record_title: 'Design review',
	record_href: '/projects/p/documents/d',
	candidates: [
		{ id: 'a', name: 'Alex Lee', summary: 'Architect', details: ['Studio North'] },
		{ id: 'b', name: 'Alex Lee', summary: 'Editor', details: [] }
	]
};

beforeEach(() => {
	vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
	vi.spyOn(knowledgeApi, 'nameMentions').mockResolvedValue({ mentions: [mention], next: null });
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

it('shows the original quote and links only the selected person', async () => {
	const answer = vi.spyOn(knowledgeApi, 'answerNameMention').mockResolvedValue({ ok: true });
	const onLinked = vi.fn();
	render(KnowledgeNameMentions, { onClose: vi.fn(), onLinked });
	expect(await screen.findByText(mention.quote!)).toBeTruthy();
	expect(screen.getByRole('link', { name: /Document.*Design review/ })).toHaveAttribute(
		'href',
		mention.record_href
	);
	await fireEvent.click(
		screen.getByRole('button', { name: /Alex Lee Architect Studio North Link/ })
	);
	await waitFor(() => expect(onLinked).toHaveBeenCalledWith('a'));
	expect(answer).toHaveBeenCalledExactlyOnceWith('mention', 'a');
	expect(screen.getByText('No names left to review.')).toBeTruthy();
});

it('keeps a name pending when the reviewer closes and only dismisses it on request', async () => {
	const answer = vi.spyOn(knowledgeApi, 'answerNameMention').mockResolvedValue({ ok: true });
	const onClose = vi.fn();
	const onLinked = vi.fn();
	const first = render(KnowledgeNameMentions, { onClose, onLinked });
	await screen.findByText(mention.quote!);
	await fireEvent.click(screen.getByRole('button', { name: 'Done for now' }));
	expect(onClose).toHaveBeenCalledOnce();
	expect(answer).not.toHaveBeenCalled();
	first.unmount();
	render(KnowledgeNameMentions, { onClose, onLinked });
	await fireEvent.click(await screen.findByRole('button', { name: 'Dismiss this mention' }));
	await waitFor(() => expect(screen.getByText('No names left to review.')).toBeTruthy());
	expect(answer).toHaveBeenCalledExactlyOnceWith('mention', null);
	expect(onLinked).not.toHaveBeenCalled();
});
