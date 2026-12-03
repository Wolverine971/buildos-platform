// apps/web/src/lib/tests/agentic-e2e/scenarios/document-tree-card.helpers.ts
//
// Shared by the live scenarios that end on a rearrange card (`propose_document_tree`):
// find the card, compute what it would do with the same engine the click uses, click Apply
// and Undo through the real routes as the signed-in test user, and read the tree back.
import {
	documentTreeFolderId,
	parseDocumentTreePayload,
	proposalCardVisibleDigest,
	type DocumentTreeProposalPayloadV1
} from '@buildos/shared-agent-ops/chat-cards/proposal-card';
import {
	computeDocTreePlan,
	type DocTreePlanResult
} from '@buildos/shared-agent-ops/ontology/doc-tree-plan';
import type { DocTreeNode } from '@buildos/shared-agent-ops/ontology/onto-api';
import type { ScenarioContext, TurnResult } from '../harness/types';
import { getToolExecutions, type DocumentTreeNode } from '../harness/telemetry';
import { createAuthenticatedHarnessFetch } from '../harness/worker-client';
import { findReadyProposalCard } from './workspace-chat/fixture';
import { writeRunNote } from '../harness/run-notes';

export const PROPOSE_DOCUMENT_TREE_TOOL = 'propose_document_tree';

export type TreeCard = {
	cardId: string;
	sessionId: string;
	payload: DocumentTreeProposalPayloadV1;
};

/** Leaves may have no `children` array: the engine's computed tree omits it. */
export function collectDocumentParents(
	nodes: DocumentTreeNode[] | undefined,
	parentId: string | null = null,
	result = new Map<string, string>()
): Map<string, string> {
	for (const node of nodes ?? []) {
		if (parentId) result.set(node.id, parentId);
		collectDocumentParents(node.children, node.id, result);
	}
	return result;
}

export function collectDocumentIds(
	nodes: DocumentTreeNode[] | undefined,
	result: string[] = []
): string[] {
	for (const node of nodes ?? []) {
		result.push(node.id);
		collectDocumentIds(node.children, result);
	}
	return result;
}

/** The last ready rearrange card of the turn: from the live stream, else the durable rows. */
export async function readyTreeCard(turn: TurnResult, ctx: ScenarioContext): Promise<TreeCard> {
	const candidates: unknown[] = turn.toolResults.filter(
		(result) => result.tool_name === PROPOSE_DOCUMENT_TREE_TOOL
	);
	if (turn.streamRunId) {
		const executions = await getToolExecutions(ctx.db.admin, turn.streamRunId);
		candidates.push(
			...executions
				.filter((execution) => execution.tool_name === PROPOSE_DOCUMENT_TREE_TOOL)
				.map((execution) => execution.result)
		);
	}
	const cards = candidates
		.map((candidate) => findReadyProposalCard(candidate))
		.filter((card): card is Record<string, unknown> => card !== null);
	const envelope = cards.at(-1);
	const action = envelope?.client_action as Record<string, unknown> | undefined;
	const payload = parseDocumentTreePayload(action?.payload);
	if (!envelope || envelope.kind !== 'document_tree' || !payload) {
		throw new Error(
			`[assert] expected a ready rearrange card from ${PROPOSE_DOCUMENT_TREE_TOOL}; got ` +
				(candidates.map((value) => JSON.stringify(value).slice(0, 400)).join(' | ') ||
					'(no result)')
		);
	}
	writeRunNote('rearrange card', {
		tools: turn.toolCalls.map((call) => call.function.name),
		reply: turn.assistantText,
		note: payload.note,
		counts: payload.view.counts,
		lines: payload.view.lines.map(
			(line) =>
				`${'  '.repeat(line.depth)}${line.title}` +
				(line.mark === 'new'
					? ' [new folder]'
					: line.mark === 'moved'
						? ` [moved from ${line.from ?? 'top level'}]`
						: '')
		),
		flags: payload.view.flags.map((flag) => flag.message)
	});
	return {
		cardId: String(envelope.card_id),
		sessionId: String(action?.session_id ?? turn.sessionId),
		payload
	};
}

/** What the card's plan does to this tree, computed by the engine the click uses. */
export function computeCardPlan(card: TreeCard, root: DocumentTreeNode[]): DocTreePlanResult {
	return computeDocTreePlan(root as unknown as DocTreeNode[], card.payload.plan, {
		folderId: (ref) => documentTreeFolderId(card.cardId, ref)
	});
}

type Reply = { status: number; json: Record<string, any> | null };

/** Click Apply (with what the card showed) and Undo through the real routes. */
export function cardClicks(ctx: ScenarioContext, card: TreeCard) {
	const click = createAuthenticatedHarnessFetch(ctx.baseUrl, ctx.cookie);
	const url = `${ctx.baseUrl}/api/chat/proposal-cards/${card.cardId}`;
	const post = async (suffix: string, body: Record<string, unknown>): Promise<Reply> => {
		const response = await click(`${url}${suffix}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ session_id: card.sessionId, ...body })
		});
		return {
			status: response.status,
			json: (await response.json().catch(() => null)) as Record<string, any> | null
		};
	};
	return {
		async apply(): Promise<void> {
			const reply = await post('', {
				choice: 'apply',
				seen_digest: proposalCardVisibleDigest('document_tree', card.payload)
			});
			if (reply.status !== 200 || reply.json?.data?.resolution?.outcome !== 'applied') {
				throw new Error(
					`[assert] Apply did not go through (HTTP ${reply.status}): ${JSON.stringify(reply.json).slice(0, 500)}`
				);
			}
		},
		async undo(): Promise<void> {
			const reply = await post('/undo', {});
			if (reply.status !== 200 || reply.json?.data?.undo?.outcome !== 'undone') {
				throw new Error(
					`[assert] Undo did not go through (HTTP ${reply.status}): ${JSON.stringify(reply.json).slice(0, 500)}`
				);
			}
		}
	};
}
