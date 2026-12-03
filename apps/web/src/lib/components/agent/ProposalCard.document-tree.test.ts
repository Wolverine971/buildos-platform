// apps/web/src/lib/components/agent/ProposalCard.document-tree.test.ts
// @vitest-environment jsdom
//
// The rearrange card in the chat: the person sees where documents would land before
// anything moves, the click carries what the card showed, a teammate's change redraws the
// card with two honest choices, and Undo confirms first.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import {
	proposalCardVisibleDigest,
	type DocumentTreeProposalPayloadV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import ProposalCard from './ProposalCard.svelte';
import { clearProposalCardState } from './proposal-card-state.svelte';
import { card, fixtureId, jsonResponse } from './proposal-cards.fixture';
import { documentTreeActions } from './proposal-cards';

const PROJECT = fixtureId(70);
const HOW = fixtureId(71);
const GEAR = fixtureId(72);
const CHECKLIST = fixtureId(73);
const PORTRAITS = fixtureId(74);
const INSTRUCTORS = fixtureId(75);

function treePayload(
	view: Partial<DocumentTreeProposalPayloadV1['view']> = {}
): DocumentTreeProposalPayloadV1 {
	return {
		version: 1,
		project: { id: PROJECT, name: 'Photo School' },
		plan: {
			folders: [{ ref: 'how', title: 'How we do things', top_level: true }],
			placements: [
				{ document_id: GEAR, parent_ref: 'how' },
				{ document_id: CHECKLIST, parent_ref: 'how' },
				{ document_id: PORTRAITS, parent_ref: 'how' }
			]
		},
		basis: {
			version: 7,
			parents: { [GEAR]: null, [CHECKLIST]: null, [PORTRAITS]: INSTRUCTORS }
		},
		view: {
			lines: [
				{
					depth: 0,
					id: HOW,
					title: 'How we do things',
					mark: 'new',
					from: null,
					inside: 0
				},
				{
					depth: 1,
					id: GEAR,
					title: 'Gear order forms',
					mark: 'moved',
					from: null,
					inside: 0
				},
				{
					depth: 1,
					id: CHECKLIST,
					title: 'Shoot day checklist',
					mark: 'moved',
					from: null,
					inside: 0
				},
				{
					depth: 1,
					id: PORTRAITS,
					title: 'Portraits guide',
					mark: 'moved',
					from: 'Instructors',
					inside: 0
				}
			],
			lines_total: 4,
			counts: { folders: 1, moves: 3, unchanged: 0, stays: 38 },
			flags: [],
			conflicts: [],
			errors: [],
			rest: null,
			...view
		},
		note: 'Groups the how-to documents.'
	};
}

const CONFLICT = {
	code: 'document_moved',
	document_id: PORTRAITS,
	message: '"Portraits guide" was moved to "Marketing" after this plan was drawn up.'
};

function stubFetch(...responses: Response[]) {
	const fetchMock = vi.fn();
	for (const response of responses) fetchMock.mockImplementationOnce(async () => response);
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
}
const body = (call: unknown[] | undefined) =>
	JSON.parse(String((call?.[1] as RequestInit | undefined)?.body ?? '{}'));

function applied(target: { card_id: string }, receipt: Record<string, unknown>) {
	return jsonResponse(200, {
		success: true,
		data: {
			resolution: {
				version: 1,
				card_id: target.card_id,
				kind: 'document_tree',
				choice: 'apply',
				outcome: 'applied',
				resolved_at: new Date().toISOString(),
				reason_code: null,
				receipt: {
					tree_version: 8,
					mode: 'all',
					created_folder_ids: [HOW],
					moved: 3,
					skipped: 0,
					inverse: {
						placements: [{ document_id: GEAR, top_level: true, position: 3 }],
						removals: [{ document_id: HOW }]
					},
					placed: { version: 8, parents: { [GEAR]: HOW } },
					...receipt
				}
			}
		}
	});
}

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	clearProposalCardState();
});

describe('ProposalCard: rearranging documents', () => {
	it('shows where documents would land and what stays, before anything moves', () => {
		render(ProposalCard, { props: { card: card('document_tree', treePayload()) } });

		expect(screen.getByRole('heading', { level: 3 }).textContent).toBe(
			'Rearrange 3 documents into 1 new folder in Photo School'
		);
		const body = screen.getByTestId('document-tree-proposal-body');
		expect(body.textContent).toContain('Groups the how-to documents.');
		expect(body.textContent).toContain('How we do things');
		expect(body.textContent).toContain('New folder');
		expect(body.textContent?.replace(/\s+/g, ' ')).toContain(
			'Portraits guide from Instructors'
		);
		expect(body.textContent?.replace(/\s+/g, ' ')).toContain(
			'Gear order forms from the top level'
		);
		expect(screen.getByTestId('document-tree-stays').textContent).toBe(
			'38 other documents stay exactly where they are.'
		);
		expect(screen.getByRole('button', { name: 'Move 3 documents' })).toBeTruthy();
		expect(screen.queryByTestId('document-tree-conflicts')).toBeNull();
		expect(screen.queryByTestId('proposal-card-apply-all')).toBeNull();
		expect(body.textContent).not.toContain(String.fromCharCode(0x2014));
	});

	it('sends the choice with what the card showed, then reads Done with an Undo', async () => {
		const payload = treePayload();
		const tree = card('document_tree', payload);
		const fetchMock = stubFetch(applied(tree, {}));
		render(ProposalCard, { props: { card: tree } });

		await fireEvent.click(screen.getByRole('button', { name: 'Move 3 documents' }));

		await waitFor(() =>
			expect(screen.getByTestId('proposal-card-result').textContent).toContain(
				'Rearranged 3 documents into 1 new folder.'
			)
		);
		expect(body(fetchMock.mock.calls[0])).toMatchObject({
			choice: 'apply',
			seen_digest: proposalCardVisibleDigest('document_tree', payload)
		});
		expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
	});

	it('redraws with what a teammate changed and offers both honest choices', async () => {
		const payload = treePayload();
		const tree = card('document_tree', payload);
		const fresh = treePayload({ conflicts: [CONFLICT], rest: { folders: 1, moves: 2 } });
		const freshDigest = proposalCardVisibleDigest('document_tree', fresh);
		const fetchMock = stubFetch(
			jsonResponse(409, {
				success: false,
				error: 'Someone changed these documents since you looked.',
				code: 'PREVIEW_CHANGED',
				details: { view: fresh, digest: freshDigest }
			}),
			applied(tree, { mode: 'rest', moved: 2, skipped: 1 })
		);
		render(ProposalCard, { props: { card: tree } });

		await fireEvent.click(screen.getByRole('button', { name: 'Move 3 documents' }));

		const changed = await screen.findByTestId('document-tree-conflicts');
		expect(changed.textContent).toContain('Changed since this was proposed');
		expect(changed.textContent).toContain('"Portraits guide" was moved to "Marketing"');
		expect(screen.getByRole('button', { name: 'Move the other 2' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Move all 3 anyway' })).toBeTruthy();
		// Nothing was applied by the first click.
		expect(screen.queryByTestId('proposal-card-result')).toBeNull();

		await fireEvent.click(screen.getByRole('button', { name: 'Move the other 2' }));

		await waitFor(() =>
			expect(screen.getByTestId('proposal-card-result').textContent).toContain(
				'1 document a teammate had moved or removed was left alone.'
			)
		);
		expect(body(fetchMock.mock.calls[1])).toMatchObject({
			choice: 'apply_rest',
			seen_digest: freshDigest
		});
	});

	it('"Move all anyway" sends apply with the refreshed view', async () => {
		const fresh = treePayload({ conflicts: [CONFLICT], rest: { folders: 1, moves: 2 } });
		const tree = card('document_tree', fresh);
		const fetchMock = stubFetch(applied(tree, {}));
		render(ProposalCard, { props: { card: tree } });

		await fireEvent.click(screen.getByTestId('proposal-card-apply-all'));

		await waitFor(() => expect(screen.getByTestId('proposal-card-result')).toBeTruthy());
		expect(body(fetchMock.mock.calls[0])).toMatchObject({
			choice: 'apply',
			seen_digest: proposalCardVisibleDigest('document_tree', fresh)
		});
	});

	it('asks before undoing and says what Undo leaves alone', async () => {
		const tree = card('document_tree', treePayload());
		stubFetch(applied(tree, {}));
		render(ProposalCard, { props: { card: tree } });
		await fireEvent.click(screen.getByRole('button', { name: 'Move 3 documents' }));
		await fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));

		const confirm = screen.getByTestId('proposal-card-undo-confirm');
		expect(confirm.textContent).toContain('Put these documents back where they were?');
		expect(confirm.textContent?.replace(/\s+/g, ' ')).toContain(
			'Anything a teammate moved since stays where they put it.'
		);
	});
});

describe('which buttons the rearrange card offers', () => {
	const actions = (view: Partial<DocumentTreeProposalPayloadV1['view']>) =>
		documentTreeActions(treePayload(view));

	it('a clean plan: one button', () => {
		expect(actions({})).toMatchObject({
			main: { choice: 'apply', label: 'Move 3 documents' },
			secondary: null
		});
	});

	it('a teammate moved one: the rest is the main choice, everything is the second', () => {
		expect(actions({ conflicts: [CONFLICT], rest: { folders: 1, moves: 2 } })).toMatchObject({
			main: { choice: 'apply_rest', label: 'Move the other 2' },
			secondary: { choice: 'apply', label: 'Move all 3 anyway' }
		});
	});

	it('a planned document was deleted: only the rest can be applied', () => {
		expect(
			actions({
				conflicts: [{ ...CONFLICT, code: 'document_gone' }],
				errors: [{ code: 'document_not_found', message: 'Gone.' }],
				rest: { folders: 1, moves: 2 }
			})
		).toMatchObject({ main: { choice: 'apply_rest' }, secondary: null });
	});

	it('the plan no longer fits and nothing can be left out: no apply button at all', () => {
		const blocked = actions({ errors: [{ code: 'inside_itself', message: 'Loop.' }] });
		expect(blocked.main).toBeNull();
		expect(blocked.secondary).toBeNull();
		expect(blocked.hint).toContain('Ask for a new one');
	});
});
