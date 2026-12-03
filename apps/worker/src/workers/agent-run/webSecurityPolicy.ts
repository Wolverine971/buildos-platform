// apps/worker/src/workers/agent-run/webSecurityPolicy.ts
import {
	AGENT_OP_WEB_READ_CATALOG,
	AGENT_OP_WEB_SEARCH,
	AGENT_OP_WEB_VISIT,
	defaultAllowedOpsForMode,
	isReadOp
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
 * Ops a fixed-address run that applies its changes without review never gets. Project,
 * goal and milestone names show live on the person's public builder pages, so changing
 * them is out (reading them is fine). The knowledge graph spans every project, so page
 * text could have it copied into a shared project (or plant false facts in it) with
 * nobody looking: all of it is out. An op not known as a read counts as a change.
 */
function unsafeWithoutReview(op: string): boolean {
	if (op.startsWith('knowledge.')) return true;
	const showsOnPublicPages =
		op.startsWith('onto.project.') ||
		op.startsWith('onto.goal.') ||
		op.startsWith('onto.milestone.');
	return showsOnPublicPages && !isReadOp(op);
}

/**
 * Autonomous runs are either workspace-capable or web-capable, never both, with one
 * narrow exception ("fixed addresses"). This keeps workspace/private values (including
 * same-batch reads) from becoming model-authored search queries or URL-selection
 * signals. Dedicated deep-research children already use an explicit web-only allowlist.
 *
 * The exception: a run whose job names web addresses the person typed themselves
 * (webAddressApproval.ts) keeps util.web.visit for exactly those addresses. It never gets
 * web search, so it cannot choose where a request goes; every address was fixed before it
 * read anything private. It also loses ops that reach outside BuildOS. This holds whether
 * its changes wait for the person's approval or apply as it goes (the person chooses per
 * job). A run that applies directly also loses the ops in unsafeWithoutReview and may
 * not edit a document with a public page (publicDocumentTarget, documentHasPublicPage),
 * so page text cannot steer private notes onto the web or across projects.
 */
export function resolveSegregatedAgentRunAllowedOps(params: {
	mode: 'read_only' | 'read_write';
	allowedOps: string[] | null;
	/** Addresses the person typed (webAddressApproval.ts). */
	approvedWebAddresses?: readonly string[];
	/** True when the run's writes apply without the person's review. */
	writesApplyDirectly?: boolean;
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
		(params.approvedWebAddresses?.length ?? 0) > 0 && granted.includes(AGENT_OP_WEB_VISIT);
	if (fixed) {
		return {
			allowedOps: [
				...granted.filter(
					(op) =>
						!isWebOp(op) &&
						!reachesOutside(op) &&
						!(params.writesApplyDirectly === true && unsafeWithoutReview(op))
				),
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

/**
 * The document an op would rewrite, for ops that change a document's visible text
 * (a table is a document; its id is the document id). Undefined for other ops.
 */
export function publicDocumentTarget(
	op: string,
	args: Record<string, unknown>
): { documentId: unknown } | undefined {
	if (op === 'onto.document.update') return { documentId: args.document_id };
	if (op === 'onto.table.update' || op === 'onto.table.rows.update') {
		return { documentId: args.table_id };
	}
	return undefined;
}

type AdminClient = { from(table: string): any };

/**
 * True when the document has a public page that is live or waiting to go live: its text
 * can reach the web. Fails closed (an error or an odd id counts as public).
 */
export async function documentHasPublicPage(
	admin: AdminClient,
	documentId: unknown
): Promise<boolean> {
	if (typeof documentId !== 'string' || !documentId.trim()) return true;
	try {
		const { data, error } = await admin
			.from('onto_public_pages')
			.select('id')
			.eq('document_id', documentId.trim())
			.in('public_status', ['live', 'pending_confirmation'])
			.limit(1);
		if (error) return true;
		return Array.isArray(data) && data.length > 0;
	} catch {
		return true;
	}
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
