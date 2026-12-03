// apps/web/src/lib/components/agent/ProposalCard.document-changes.test.ts
// @vitest-environment jsdom
//
// The document changes card in the chat: the person sees what each draft does and what it
// was not sure about before anything is saved, can leave a document out, the click carries
// exactly what was ticked, and afterwards every row says what happened to it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import {
	documentChangeBodyHash,
	proposalCardVisibleDigest,
	type DocumentChangeDetailsV1,
	type DocumentChangeRowV1,
	type DocumentChangesProposalPayloadV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import ProposalCard from './ProposalCard.svelte';
import { clearProposalCardState } from './proposal-card-state.svelte';
import { card, fixtureId, jsonResponse } from './proposal-cards.fixture';

const PROJECT = fixtureId(80);
const SAM = fixtureId(81);
const JO = fixtureId(82);
const LEE = fixtureId(83);
const RESEARCH = fixtureId(84);
const AT = '2026-12-03T06:00:00.000Z';

const row = (
	over: Partial<DocumentChangeRowV1> & Pick<DocumentChangeRowV1, 'key' | 'action'>
): DocumentChangeRowV1 => ({
	document_id: over.action === 'create' ? null : over.key,
	title: 'Untitled',
	new_title: null,
	parent_id: null,
	base_updated_at: over.action === 'create' ? null : AT,
	before_hash: null,
	after_hash: null,
	summary: 'changed',
	unsure: [],
	sources: [],
	...over
});

const SAM_BEFORE = '# Sam\n\n1. Where did you grow up?\n2. Award name?';
const SAM_AFTER = '# Sam\n\n1. Award name?';
const JO_AFTER = '# Jo\n\n1. Exact service dates?';
const hash = documentChangeBodyHash;

/** What GET …/details answers: the text the card only carries fingerprints of. */
const details = (): DocumentChangeDetailsV1 => ({
	[SAM]: {
		before: SAM_BEFORE,
		after: SAM_AFTER,
		kept: ['Award name'],
		removed: ['1 question the research answers'],
		unsure: ['The research gives two different retirement months.']
	},
	'new-2': { before: null, after: JO_AFTER, kept: [], removed: [], unsure: [] }
});

function changesPayload(): DocumentChangesProposalPayloadV1 {
	return {
		version: 1,
		project: { id: PROJECT, name: 'Climbing school' },
		goal: 'Keep only the questions the research has not answered.',
		rows: [
			row({
				key: SAM,
				action: 'rewrite',
				title: 'Sam sheet',
				before_hash: hash(SAM_BEFORE),
				after_hash: hash(SAM_AFTER),
				summary: '2 questions down to 1',
				unsure: ['The research gives two different retirement months.'],
				sources: [{ id: RESEARCH, title: 'Sam research' }]
			}),
			row({
				key: 'new-2',
				action: 'create',
				title: 'Jo sheet',
				after_hash: hash(JO_AFTER),
				summary: 'New sheet, 1 question'
			}),
			row({
				key: LEE,
				action: 'archive',
				title: 'Lee sheet',
				before_hash: hash('# Lee'),
				summary: 'Moved to the archive. It can be brought back.'
			})
		],
		failed: [{ key: JO, title: 'Kim sheet', reason: 'The draft came back empty.' }],
		note: null
	};
}

function stubFetch(...responses: Response[]) {
	const fetchMock = vi.fn();
	for (const response of responses) fetchMock.mockImplementationOnce(async () => response);
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
}
const sent = (call: unknown[] | undefined) =>
	JSON.parse(String((call?.[1] as RequestInit | undefined)?.body ?? '{}'));

function saved(target: { card_id: string }, statuses: Record<string, string>) {
	const payload = changesPayload();
	return jsonResponse(200, {
		success: true,
		data: {
			resolution: {
				version: 1,
				card_id: target.card_id,
				kind: 'document_changes',
				choice: 'apply',
				outcome: 'applied',
				resolved_at: new Date().toISOString(),
				reason_code: null,
				receipt: {
					rows: payload.rows.map((entry) => ({
						key: entry.key,
						action: entry.action,
						document_id: entry.document_id ?? fixtureId(99),
						status: statuses[entry.key] ?? 'saved',
						updated_at: AT,
						body_hash: entry.after_hash,
						restore_state: entry.action === 'archive' ? 'draft' : null
					})),
					saved: 0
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

describe('ProposalCard: changes to several documents', () => {
	it('shows what each draft does, what it checked, and what it was not sure about', async () => {
		const shown = card('document_changes', changesPayload());
		const fetchMock = stubFetch(
			jsonResponse(200, { success: true, data: { details: details() } })
		);
		render(ProposalCard, { props: { card: shown } });

		expect(screen.getByRole('heading', { level: 3 }).textContent).toBe(
			'Changes to 3 documents in Climbing school (1 rewritten, 1 new, 1 archived)'
		);
		const body = screen.getByTestId('document-changes-proposal-body');
		const text = body.textContent!.replace(/\s+/g, ' ');
		expect(text).toContain(
			'What each draft does: Keep only the questions the research has not answered.'
		);
		expect(text).toContain('Sam sheet Rewrite');
		expect(text).toContain('2 questions down to 1');
		expect(text).toContain('Checked against Sam research');
		expect(text).toContain('Not sure: The research gives two different retirement months.');
		expect(text).toContain('Jo sheet New');
		expect(text).toContain('Lee sheet Archive');
		expect(screen.getByTestId('document-changes-not-drafted').textContent).toContain(
			'Kim sheet: The draft came back empty.'
		);
		expect(screen.getByRole('button', { name: 'Save 3 changes' })).toBeTruthy();
		// The documents themselves stay folded away until asked for.
		expect(text).not.toContain('Where did you grow up');
		expect(body.textContent).not.toContain(String.fromCharCode(0x2014));

		// The card arrived without any document text: only fingerprints.
		expect(JSON.stringify(shown)).not.toContain('Where did you grow up');
		expect(fetchMock).not.toHaveBeenCalled();

		// An archive has no text to compare; the other two can be opened, and opening one
		// fetches the text for the card once.
		const toggles = screen.getAllByRole('button', { name: 'See changes' });
		expect(toggles).toHaveLength(2);
		await fireEvent.click(toggles[0]!);
		await waitFor(() => expect(body.textContent).toContain('Where did you grow up'));
		const opened = body.textContent!.replace(/\s+/g, ' ');
		expect(opened).toContain('Kept');
		expect(opened).toContain('Removed');
		expect(opened).toContain('1 question the research answers');
		expect(screen.getByRole('button', { name: 'Hide changes' })).toBeTruthy();
		expect(String(fetchMock.mock.calls[0]![0])).toBe(
			`/api/chat/proposal-cards/${shown.card_id}/details?session_id=${shown.client_action.session_id}`
		);
		await fireEvent.click(screen.getByRole('button', { name: 'See changes' }));
		await waitFor(() => expect(body.textContent).toContain('Exact service dates'));
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('says which drafts were checked line by line, with the proof and what was kept', async () => {
		const payload = changesPayload();
		payload.rows[0] = {
			...payload.rows[0]!,
			summary:
				'1 line taken out, each backed by the research. 1 line the draft wanted out was kept.',
			unsure: [],
			check: { status: 'checked', removed: 1, kept_back: 1 }
		};
		payload.rows[1] = {
			...payload.rows[1]!,
			check: { status: 'unchecked', removed: 0, kept_back: 0 }
		};
		const text = details();
		text[SAM] = {
			...text[SAM]!,
			kept: [],
			removed: [],
			unsure: [],
			proof: [
				{
					line: 'Where did you grow up?',
					quote: 'Sam grew up in Ohio.',
					source: 'Sam research'
				}
			],
			put_back: [{ line: 'Award name?', why: 'Nothing in the research settles it.' }]
		};
		const shown = card('document_changes', payload);
		stubFetch(jsonResponse(200, { success: true, data: { details: text } }));
		render(ProposalCard, { props: { card: shown } });

		const badges = screen.getAllByTestId('document-changes-check');
		expect(badges.map((badge) => [badge.dataset.check, badge.textContent!.trim()])).toEqual([
			['checked', 'Checked'],
			['unchecked', 'Not checked']
		]);
		await fireEvent.click(screen.getAllByRole('button', { name: 'See changes' })[0]!);
		await waitFor(() => expect(screen.getByTestId('document-changes-proof')).toBeTruthy());
		const proof = screen
			.getByTestId('document-changes-proof')
			.textContent!.replace(/\s+/g, ' ');
		expect(proof).toContain('Where did you grow up?');
		expect(proof).toContain('\u201cSam grew up in Ohio.\u201d (Sam research)');
		const kept = screen
			.getByTestId('document-changes-put-back')
			.textContent!.replace(/\s+/g, ' ');
		expect(kept).toContain('Kept, though the draft wanted it out');
		expect(kept).toContain('Award name? Nothing in the research settles it.');
	});

	it('says so and offers another try when the text cannot be loaded, and never shows text that does not match the card', async () => {
		const wrong = details();
		wrong[SAM]!.after = '# Sam\n\nText the card never fingerprinted.';
		const fetchMock = stubFetch(
			jsonResponse(200, { success: true, data: { details: wrong } }),
			jsonResponse(200, { success: true, data: { details: details() } })
		);
		render(ProposalCard, { props: { card: card('document_changes', changesPayload()) } });
		const body = screen.getByTestId('document-changes-proposal-body');

		await fireEvent.click(screen.getAllByRole('button', { name: 'See changes' })[0]!);
		const problem = await screen.findByTestId('document-changes-load-error');
		expect(problem.textContent).toContain('Couldn’t load these changes');
		expect(body.textContent).not.toContain('never fingerprinted');

		await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
		await waitFor(() => expect(body.textContent).toContain('Where did you grow up'));
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('saves only what is ticked and then says what happened to each document', async () => {
		const payload = changesPayload();
		const changes = card('document_changes', payload);
		const fetchMock = stubFetch(saved(changes, { 'new-2': 'skipped', [LEE]: 'changed' }));
		render(ProposalCard, { props: { card: changes } });

		await fireEvent.click(screen.getByRole('checkbox', { name: 'Include Jo sheet' }));
		const save = screen.getByRole('button', { name: 'Save 2 changes' });
		await fireEvent.click(save);

		await waitFor(() =>
			expect(screen.getByTestId('proposal-card-result').textContent).toContain(
				'Saved 1 document.'
			)
		);
		expect(sent(fetchMock.mock.calls[0])).toMatchObject({
			choice: 'apply',
			seen_digest: proposalCardVisibleDigest('document_changes', payload),
			skip_keys: ['new-2']
		});
		const statuses = screen
			.getAllByTestId('document-changes-row-status')
			.map((line) => line.textContent?.trim());
		expect(statuses).toEqual([
			'Saved',
			'Left out',
			'Left alone: it changed after this draft was made'
		]);
		// Nothing left to tick once it is settled.
		expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
		expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
	});

	it('will not save an empty selection', async () => {
		const fetchMock = stubFetch();
		render(ProposalCard, { props: { card: card('document_changes', changesPayload()) } });

		for (const name of ['Include Sam sheet', 'Include Jo sheet', 'Include Lee sheet'])
			await fireEvent.click(screen.getByRole('checkbox', { name }));

		const save = screen.getByRole('button', { name: 'Save 0 changes' }) as HTMLButtonElement;
		expect(save.disabled).toBe(true);
		expect(screen.getByText(/Tick at least one document to save/)).toBeTruthy();
		await fireEvent.click(save);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
