// apps/web/src/lib/components/agent/ProposalCard.project-move.test.ts
// @vitest-environment jsdom
//
// The move card in the chat (2026-12-03, session 73d19f44): it names the folder, where it
// leaves and where it goes, how many docs ride along, and the main button sends the digest
// the card showed. The result line links to the destination and offers Undo.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import {
	projectMoveDigest,
	type ProjectMoveProposalPayloadV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import ProposalCard from './ProposalCard.svelte';
import { clearProposalCardState } from './proposal-card-state.svelte';
import { SESSION, card, fixtureId, jsonResponse } from './proposal-cards.fixture';

const CADRE = fixtureId(70);
const WAYNE = fixtureId(71);
const FOLDER = fixtureId(72);
const BATCH = fixtureId(73);

const payload: ProjectMoveProposalPayloadV1 = {
	version: 1,
	source: { id: CADRE, name: 'The Cadre' },
	target: { id: WAYNE, name: 'Wayne Strategies' },
	items: [
		{ entity: 'document', id: FOLDER, kind: 'doc', title: 'DJ Pew Pew content (Instagram)' }
	],
	nested_documents: 7,
	reason: null,
	checked_at: new Date().toISOString()
};

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	clearProposalCardState();
});

describe('ProposalCard: move to another project', () => {
	it('shows what moves and from where, then moves it with the digest it showed', async () => {
		const move = card('project_move', payload);
		const fetchMock = vi.fn(async () =>
			jsonResponse(200, {
				success: true,
				data: {
					resolution: {
						version: 1,
						card_id: move.card_id,
						kind: 'project_move',
						choice: 'apply',
						outcome: 'applied',
						resolved_at: new Date().toISOString(),
						reason_code: null,
						receipt: {
							source_project_id: CADRE,
							target_project_id: WAYNE,
							batch_id: BATCH,
							moved: 1
						}
					}
				}
			})
		);
		vi.stubGlobal('fetch', fetchMock);
		render(ProposalCard, { card: move });

		expect(
			screen.getByRole('heading', {
				name: 'Move “DJ Pew Pew content (Instagram)” to Wayne Strategies'
			})
		).toBeTruthy();
		expect(screen.getByText('Moves from The Cadre into Wayne Strategies')).toBeTruthy();
		expect(screen.getByText('Plus 7 docs filed inside it.')).toBeTruthy();

		await fireEvent.click(screen.getByRole('button', { name: 'Move to Wayne Strategies' }));
		const init = (fetchMock.mock.calls[0] as unknown[] | undefined)?.[1] as RequestInit;
		const sent = JSON.parse(String(init?.body ?? '{}'));
		expect(sent).toEqual({
			choice: 'apply',
			session_id: SESSION,
			seen_digest: projectMoveDigest(payload)
		});
		await waitFor(() =>
			expect(screen.getByTestId('proposal-card-result').textContent).toContain(
				'Moved “DJ Pew Pew content (Instagram)” and the 7 docs inside it to Wayne Strategies'
			)
		);
		expect(screen.getByRole('link', { name: /Open/ }).getAttribute('href')).toBe(
			`/projects/${WAYNE}`
		);
		// The Undo confirm names where the items go back to (it was blank before review).
		await fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
		await waitFor(() => expect(screen.getByText('Move it back to The Cadre?')).toBeTruthy());
		expect(screen.getByText(/Docs inside come back with it/)).toBeTruthy();
	});
});
