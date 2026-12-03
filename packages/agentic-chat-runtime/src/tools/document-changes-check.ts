// packages/agentic-chat-runtime/src/tools/document-changes-check.ts
//
// The step between a draft and the card, for a document that is being rewritten: have two
// independent checkers go through the draft line by line (document-draft-checker.ts), and
// when the draft only takes lines out, rebuild the document in code from the original with
// only the removals both checkers could back up (document-draft-repair.ts).
//
// What comes out is one of three things, and the card says which:
//   checked         the rebuilt document, the proof for every line taken out, and the lines
//                   the draft wanted out that were kept
//   nothing_proven  the checkers could back up none of the removals: the document stays as
//                   it is and is listed as not included
//   unchecked       the check cannot vouch for this draft (it adds or rewrites text, or a
//                   checker did not finish). The draft goes on the card as written, marked.
//
// Measured 2026-12-03: one checker from a cheap model waved through 2 of 26 planted mistakes;
// two from different model families that must agree stopped all 26. So fewer than two
// checkers is never "checked".
import {
	DOCUMENT_CHANGES_CARD_LIMITS,
	type DocumentChangeProofV1,
	type DocumentChangePutBackV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import {
	lineDelta,
	type DocumentDraftCheckInputV1,
	type DocumentDraftCheckV1,
	type DocumentDraftCheckerPortV1,
	type DraftCheckLineV1
} from './document-draft-checker';
import { combineDocumentDraftChecks, repairDraftByRestoring } from './document-draft-repair';

export const DOCUMENT_CHANGES_MIN_CHECKERS = 2;
/** Shown on a draft whose check could not run to the end. */
export const CHECK_DID_NOT_FINISH =
	'The line-by-line check did not finish, so this draft is as it was written. Read it before saving.';

export type CheckedDraftV1 =
	| {
			kind: 'checked';
			/** The original with only the backed-up removals taken out. */
			content: string;
			proof: DocumentChangeProofV1[];
			putBack: DocumentChangePutBackV1[];
			/** Counts before the lists were cut to fit the card. */
			removed: number;
			keptBack: number;
			/** Kept lines the sources give different answers for: worth the person's eye. */
			disagreements: string[];
	  }
	| { kind: 'nothing_proven'; keptBack: number }
	| { kind: 'unchecked'; reasons: string[] };

const LIMITS = DOCUMENT_CHANGES_CARD_LIMITS;
const clip = (text: string, max: number) =>
	text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** Why a line was kept, in plain words, from the check's verdict (never from model prose). */
function keptBecause(line: DraftCheckLineV1): string {
	switch (line.verdict) {
		case 'sources_disagree':
			return 'The research gives different answers.';
		case 'partly':
			return 'The research answers only part of it.';
		case 'unsupported':
			return 'Nothing in the research settles it.';
		default:
			return 'The proof for it could not be confirmed.';
	}
}

/**
 * Runs every checker on one draft and turns the result into what the card shows. Never
 * throws: a checker that fails makes the draft "unchecked".
 */
export async function checkAndRebuildDraft(
	checkers: readonly DocumentDraftCheckerPortV1[],
	input: DocumentDraftCheckInputV1 & { before: string }
): Promise<CheckedDraftV1> {
	const didNotFinish: CheckedDraftV1 = {
		kind: 'unchecked',
		reasons: [CHECK_DID_NOT_FINISH]
	};
	if (checkers.length < DOCUMENT_CHANGES_MIN_CHECKERS) return didNotFinish;
	const settled = await Promise.allSettled(checkers.map((check) => check(input)));
	const checks: DocumentDraftCheckV1[] = [];
	for (const result of settled) {
		if (result.status !== 'fulfilled') return didNotFinish;
		checks.push(result.value);
	}
	let combined: DocumentDraftCheckV1 | null = checks[0]!;
	for (const next of checks.slice(1)) {
		combined = combineDocumentDraftChecks(combined, next);
		if (!combined) return didNotFinish;
	}

	// A check that did not cover every line (too many lines, or an answer in the wrong shape)
	// is not a verdict on the draft.
	if ([...combined.removed, ...combined.added].some((line) => line.verdict === 'unchecked'))
		return didNotFinish;
	if (combined.removed.length === 0 && combined.added.length === 0) {
		return {
			kind: 'unchecked',
			reasons: [
				'This draft only moves or renumbers lines, so there was nothing to check line by line. Read it before saving.'
			]
		};
	}

	const repair = repairDraftByRestoring(input.before, input.after, combined);
	if (!repair) {
		// The draft adds, moves or rewrites text. The check's findings still go on the card.
		return {
			kind: 'unchecked',
			reasons: [
				'This draft adds, moves or rewrites text, so it was not checked line by line. Read it before saving.',
				...combined.reasons
			]
		};
	}
	// Prove the rebuild on its own terms, without trusting how it was made: it must be the
	// original with lines missing and nothing else, and every missing line must be one that
	// every checker let go.
	const allowed = new Set(combined.removed.filter((line) => line.ok).map((line) => line.text));
	const delta = lineDelta(input.before, repair.content);
	if (!delta.pureDeletion || delta.removed.some((text) => !allowed.has(text)))
		return didNotFinish;
	const kept = repair.restored;
	const cut = repair.removed;
	if (delta.removed.length === 0 || cut.length === 0)
		return { kind: 'nothing_proven', keptBack: kept.length };

	return {
		kind: 'checked',
		content: repair.content,
		removed: cut.length,
		keptBack: kept.length,
		proof: cut.slice(0, LIMITS.check_lines).map((line) => {
			const quote = line.quotes.find((entry) => entry.found);
			return {
				line: clip(line.text, LIMITS.check_line),
				quote: clip(quote?.quote ?? '', LIMITS.check_quote),
				source: clip(quote?.source ?? '', LIMITS.title)
			};
		}),
		putBack: kept.slice(0, LIMITS.check_lines).map((line) => ({
			line: clip(line.text, LIMITS.check_line),
			why: keptBecause(line)
		})),
		disagreements: kept
			.filter((line) => line.verdict === 'sources_disagree')
			.map(
				(line) =>
					`The research gives different answers for "${clip(line.text, 120)}". It was kept.`
			)
	};
}
