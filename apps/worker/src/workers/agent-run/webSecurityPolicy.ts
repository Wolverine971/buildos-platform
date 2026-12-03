// apps/worker/src/workers/agent-run/webSecurityPolicy.ts
import {
	AGENT_OP_WEB_READ_CATALOG,
	AGENT_OP_WEB_SEARCH,
	AGENT_OP_WEB_VISIT,
	defaultAllowedOpsForMode
} from '@buildos/shared-agent-ops';

function isWebOp(op: string): boolean {
	return AGENT_OP_WEB_READ_CATALOG.some((webOp) => webOp === op);
}

/**
 * Ops a fixed-address run never gets: they reach people or systems outside BuildOS
 * (calendar invites go to guests, access requests notify other people).
 */
function reachesOutside(op: string): boolean {
	return op.startsWith('cal.') || op === 'knowledge.request_access';
}

/**
 * Autonomous runs are either workspace-capable or web-capable, never both, with one
 * narrow exception ("fixed addresses"). This keeps workspace/private values (including
 * same-batch reads) from becoming model-authored search queries or URL-selection
 * signals. Dedicated deep-research children already use an explicit web-only allowlist.
 *
 * The exception: a run whose writes all wait for the person's approval, and whose job
 * names web addresses the person typed themselves (webAddressApproval.ts), keeps
 * util.web.visit for exactly those addresses. It never gets web search, so it cannot
 * choose where a request goes; every address was fixed before it read anything private.
 * It also loses ops that reach outside BuildOS.
 */
export function resolveSegregatedAgentRunAllowedOps(params: {
	mode: 'read_only' | 'read_write';
	allowedOps: string[] | null;
	/** Addresses the person typed (webAddressApproval.ts). */
	approvedWebAddresses?: readonly string[];
	/** True when every write is staged for the person's approval. */
	writesWaitForApproval?: boolean;
}): { allowedOps: string[]; webScopeRemoved: boolean; fixedWebAddresses: boolean } {
	const granted =
		params.allowedOps !== null
			? [...params.allowedOps]
			: [...defaultAllowedOpsForMode(params.mode), ...AGENT_OP_WEB_READ_CATALOG];
	const hasWeb = granted.some(isWebOp);
	const hasWorkspace = granted.some((op) => !isWebOp(op));
	if (!(hasWeb && hasWorkspace)) {
		return { allowedOps: granted, webScopeRemoved: false, fixedWebAddresses: false };
	}
	const fixed =
		params.writesWaitForApproval === true &&
		(params.approvedWebAddresses?.length ?? 0) > 0 &&
		granted.includes(AGENT_OP_WEB_VISIT);
	if (fixed) {
		return {
			allowedOps: [
				...granted.filter((op) => !isWebOp(op) && !reachesOutside(op)),
				AGENT_OP_WEB_VISIT
			],
			webScopeRemoved: false,
			fixedWebAddresses: true
		};
	}
	return {
		allowedOps: granted.filter((op) => !isWebOp(op)),
		webScopeRemoved: true,
		fixedWebAddresses: false
	};
}

/** Remove model-controlled provider knobs that can encode data or steer fetches. */
export function pinAgentRunWebSearchArgs(args: Record<string, unknown>): Record<string, unknown> {
	return {
		query: typeof args.query === 'string' ? args.query : '',
		search_depth: 'advanced',
		max_results: 4,
		include_answer: false
	};
}

export function isAgentRunWebSearch(op: string): boolean {
	return op === AGENT_OP_WEB_SEARCH;
}
