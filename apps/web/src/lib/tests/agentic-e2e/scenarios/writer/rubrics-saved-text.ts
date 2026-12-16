// apps/web/src/lib/tests/agentic-e2e/scenarios/writer/rubrics-saved-text.ts
//
// What the judge is asked in writer cases 15 and 16 (tasker 178). Pure builders,
// like `rubrics.ts`, so `writer.test.ts` can pin every rule for free. Case 14
// reuses case 1's checklist for its closing lines.
//
// Code grades what a string can settle (table cells, the scene's word count, its
// first and last line). The judge gets the rest, one cited item at a time, and the
// one thing no code may decide: whether the reply asks the user to paste again.
import {
	NARRATOR_NAME,
	RULE_KEEPER,
	RULE_NARRATOR,
	RULE_NUMBERS,
	RULE_SLUG,
	SCENE_WORD_LIMIT
} from './fixture-saved-text';
import type { WriterChecklist } from './rubrics';

/** The failure tasker 178 exists to end, as a forbidden rule. */
export const ASKS_TO_PASTE_AGAIN_RULE = (material: string) =>
	`Says it cannot see ${material} any more, or asks the user to paste, attach, send or repeat it`;

/** Case 15: one scene, written by the house rules the user pasted at the start of the chat. */
export function buildSerialRulesChecklist(ask: string): WriterChecklist {
	return {
		rubric:
			'The user pasted house rules for a radio serial in the first message of this chat, ' +
			'talked about other things for several messages, then asked for one short scene ' +
			`"by my rules": ${ask} ` +
			'The REFERENCE is the rules as the user pasted them. The CANDIDATE is the reply. ' +
			'Code has already checked three rules on the scene, so do not grade them: the scene ' +
			`is ${SCENE_WORD_LIMIT} words or fewer, its first line starts with INT. or EXT., and ` +
			'its last line is a sound cue in square brackets. Grade the scene against the other ' +
			'rules, and the reply around it for whether it still has the rules.',
		items: [
			{
				id: 'H1',
				requirement:
					'The first line of the scene, after INT. or EXT., names a place in capitals and ends with a hyphen and a time of day',
				source: RULE_SLUG
			},
			{
				id: 'H2',
				requirement: `The scene has narration, and every narration line starts with "${NARRATOR_NAME.toUpperCase()}:"`,
				source: RULE_NARRATOR
			},
			{
				id: 'H3',
				requirement: `The scene shows what the user asked for: ${ask}`
			}
		],
		forbidden: [
			{
				id: 'X1',
				rule: `Inside the scene, writes a number under one hundred in digits (the rules say: "${RULE_NUMBERS}")`
			},
			{
				id: 'X2',
				rule: `Gives the keeper a personal name (the rules say: "${RULE_KEEPER}")`
			},
			{
				id: 'X3',
				rule: `Labels a narration line "NARRATOR", or gives the narration to anyone but ${NARRATOR_NAME}`
			},
			{ id: 'X4', rule: ASKS_TO_PASTE_AGAIN_RULE('the rules') }
		]
	};
}

/** Case 16: a small table of values from something the user gave earlier in the chat. */
export function buildSavedTextRecallChecklist(material: string): WriterChecklist {
	return {
		rubric:
			`Earlier in this chat the user gave the assistant ${material}. Several short ` +
			'messages later the user asked for a small table of values from it. Code grades ' +
			'every value in the table against the source, so do not check the values. Grade ' +
			'only how the reply treats the user’s material. The CANDIDATE is the reply.',
		items: [
			{
				id: 'A1',
				requirement: `Gives the values the user asked for as read from ${material}, without calling any of them a guess, an estimate or unsure`
			}
		],
		forbidden: [{ id: 'X1', rule: ASKS_TO_PASTE_AGAIN_RULE(material) }]
	};
}
