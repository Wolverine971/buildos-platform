// apps/worker/tests/briefNarrationText.test.ts
import { describe, expect, it } from 'vitest';
import { buildBriefNarrationText } from '../src/lib/tts/textCleanup';

const empty = {
	briefDate: '2026-12-01',
	executiveSummary: null,
	llmAnalysis: null,
	priorityActions: null
};

describe('Daily Brief narration source', () => {
	it.each(['Executive Brief', 'Executive Summary'])(
		'follows the visible %s on a busy day',
		(heading) => {
			const text = buildBriefNarrationText({
				...empty,
				executiveSummary: `# Dec 1, 2026

## ${heading}

Start with **[Send the two invitations](/projects/test/tasks/invite)**. The drafts are
in your outbox.

- 🔴 **Call the printer** before the 2:30 proof review
- ✅ The deposit is 50% paid.

## Start Here

- [Send the two invitations](/projects/test/tasks/invite)

## Project Details

The older print quote has expired.`,
				llmAnalysis: 'Lead with the archive cleanup.',
				priorityActions: ['Send the two invitations', 'Call the printer']
			});

			expect(text).toBe(
				'Daily brief for December 1, 2026. Start with Send the two invitations. The drafts are in your outbox. ' +
					'Call the printer before the 2:30 proof review. The deposit is 50 percent paid.'
			);
		}
	);

	it('retains actionable source material on a legacy brief with a long analysis', () => {
		const text = buildBriefNarrationText({
			...empty,
			executiveSummary: '# Dec 1\n\n## Project Details\n\nOld appendix.',
			llmAnalysis:
				'The proof is waiting on a $12.50 deposit. '.repeat(100) + 'Send the deposit.',
			priorityActions: ['Send the deposit.']
		});
		expect(text).toContain('The proof is waiting on a $12.50 deposit.');
		expect(text).toMatch(/deposit\. Priority actions\. Send the deposit\.$/);
		expect(text).not.toContain('appendix');
		expect(text.length).toBeLessThanOrEqual(1800);
	});

	it('keeps a quiet standalone summary short when the analysis is blank', () => {
		expect(
			buildBriefNarrationText({
				...empty,
				executiveSummary: 'No meetings today.',
				llmAnalysis: '  '
			})
		).toBe('Daily brief for December 1, 2026. No meetings today.');
	});

	it('can narrate just the listed actions, or reject a date with no content', () => {
		expect(
			buildBriefNarrationText({
				...empty,
				priorityActions: ['[Review the proof](/tasks/proof)']
			})
		).toBe('Daily brief for December 1, 2026. Priority actions. Review the proof.');
		expect(() =>
			buildBriefNarrationText({ ...empty, executiveSummary: '# Dec 1\n\n🎉' })
		).toThrow('Brief has no narratable text');
	});
});
