// apps/web/src/lib/tests/agentic-e2e/harness/reply-checks.ts
//
// Checks on what the user was told, not on what was saved. The battery used to
// grade saved records only, so a reply could say requested work was unfinished
// after every record saved, print a raw record id, or carry a link that goes
// nowhere, and still score full marks (live battery, 2026-12-15: four such
// replies passed). Pure and dependency-free so the saved-run rescorer
// (`scripts/agentic/rescore-replies.ts`) applies the same rules.
//
// Structured formats only (a finish reason, UUIDs, markdown link targets). No
// rule here reads what the prose means.

export type ReplyFaultCode = 'false_unfinished' | 'raw_record_id' | 'dead_link';

export interface ReplyFault {
	code: ReplyFaultCode;
	detail: string;
}

/** The worker closes a turn this way when it tells the user some requested work is not done. */
const UNFINISHED_FINISH_REASON = 'mutation_unfulfilled';

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// The label may hold escaped characters and one level of square brackets: every Cedar
// project name carries "[QA BATTERY]", written "\\[QA BATTERY\\]" inside a link.
const MARKDOWN_LINK_PATTERN = /\[((?:\\.|\[[^\]\n]*\]|[^\]\\\n])*)\]\(([^)\s]*)\)/g;
/** A link target that can open something: an app path, a web address, mail, or an anchor. */
const OPENABLE_TARGET_PATTERN = /^(\/|https?:\/\/|mailto:|#)/i;

export function findReplyFaults(reply: {
	assistantText: string;
	finishedReason?: string | null;
}): ReplyFault[] {
	const faults: ReplyFault[] = [];
	if (reply.finishedReason === UNFINISHED_FINISH_REASON) {
		faults.push({
			code: 'false_unfinished',
			detail: 'the reply told the user that requested work is unfinished'
		});
	}
	const text = reply.assistantText ?? '';
	const dead = new Set<string>();
	for (const [, , target] of text.matchAll(MARKDOWN_LINK_PATTERN)) {
		if (target && !OPENABLE_TARGET_PATTERN.test(target)) dead.add(target);
	}
	for (const target of dead) {
		faults.push({
			code: 'dead_link',
			detail: `a link points at "${target}", which opens nothing`
		});
	}
	// An id inside a link target is how the link works; anywhere else the user reads it.
	const shown = text.replace(MARKDOWN_LINK_PATTERN, '[$1]');
	const ids = new Set((shown.match(UUID_PATTERN) ?? []).map((id) => id.toLowerCase()));
	if (ids.size > 0) {
		faults.push({
			code: 'raw_record_id',
			detail: `the reply shows ${ids.size} raw record ${ids.size === 1 ? 'id' : 'ids'} (${[...ids].slice(0, 3).join(', ')})`
		});
	}
	return faults;
}

/** Throws one error naming every fault, so a failed attempt explains itself. */
export function assertReplyTrustworthy(reply: {
	assistantText: string;
	finishedReason?: string | null;
}): void {
	const faults = findReplyFaults(reply);
	if (faults.length === 0) return;
	throw new Error(
		`[assert] reply fault (${faults.map((fault) => fault.code).join(', ')}): ` +
			faults.map((fault) => fault.detail).join('; ') +
			`. Assistant text: "${(reply.assistantText ?? '').slice(0, 300)}"`
	);
}
