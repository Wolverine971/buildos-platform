// apps/worker/src/workers/agentic-chat/provider/record-links.ts
import {
	collectRecordLinkEvidence,
	didGatewayExecSucceed,
	doesToolExecutionRequireUserAction,
	type FastToolExecution
} from '@buildos/agentic-chat-runtime/loop';
import { Lexer, marked } from 'marked';
import type { AgenticChatRecordIndexV1 } from './contracts';

export type RecordLinkSources = {
	contextPayload?: { data?: unknown; projectId?: unknown };
	recordIndexes?: readonly AgenticChatRecordIndexV1[];
	executions: readonly FastToolExecution[];
};
type Sources = RecordLinkSources;

// Only first-party record envelopes can supply a destination. In particular, web and
// knowledge tools may carry user-authored objects that look like BuildOS records.
const recordTools = new Set([
	'create_onto_project',
	'create_onto_task',
	'create_onto_document',
	'create_task_document',
	'update_onto_project',
	'update_onto_task',
	'update_onto_document',
	'get_onto_project_details',
	'get_onto_task_details',
	'get_onto_document_details',
	'list_onto_projects',
	'list_onto_tasks',
	'list_onto_documents',
	'search_onto_projects',
	'search_onto_tasks',
	'search_onto_documents',
	'get_workspace_overview',
	'get_project_overview',
	'get_onto_project_graph',
	'search_project',
	'search_all_projects',
	'search_buildos',
	'search_ontology',
	'get_project_cleanup',
	'explore_project',
	'list_items',
	'open_item',
	'get_document_outline',
	'get_document_path',
	'get_document_tree',
	'read_document_section',
	'list_task_documents'
]);

export const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const recordRoute = new RegExp(
	`^(https://(?:www\\.)?build-os\\.com)?/projects/(${uuid})(?:/(tasks|documents)/(${uuid}))?(/?(?:#[^\\s]*)?)$`,
	'i'
);

/** Records this turn can vouch for: admitted context, finder picks and completed first-party tools. */
export function collectTurnRecordEvidence({
	contextPayload,
	recordIndexes,
	executions
}: RecordLinkSources) {
	const refs = collectRecordLinkEvidence(contextPayload?.data);
	for (const index of recordIndexes ?? []) {
		if (index.kind === 'finder_record_index')
			refs.push(...collectRecordLinkEvidence(index.records));
	}
	for (const execution of executions) {
		const name = execution.toolCall.function.name;
		if (
			recordTools.has(name) &&
			didGatewayExecSucceed(execution) &&
			!doesToolExecutionRequireUserAction(execution)
		) {
			refs.push(...collectRecordLinkEvidence(execution.result.result, name));
		}
	}
	return refs;
}

function linkResolver(sources: Sources) {
	const { contextPayload } = sources;
	const refs = collectTurnRecordEvidence(sources);
	const projects = new Set<string>();
	if (typeof contextPayload?.projectId === 'string')
		projects.add(contextPayload.projectId.toLowerCase());
	// null records an ambiguity. Seeing the same record twice is harmless.
	type Index = Map<string, string | null>;
	const byId: Index = new Map();
	const byLabel: Index = new Map();
	function add(index: Index, key: string, url: string) {
		index.set(key, index.has(key) && index.get(key) !== url ? null : url);
	}
	for (const ref of refs) {
		const url = ref.url.toLowerCase();
		const project = url.split('/')[2]!;
		projects.add(project);
		add(byId, ref.id.toLowerCase(), url);
		if (ref.title) add(byLabel, `${project}/${ref.kind}/${ref.title}`, url);
	}

	// Use only canonical routes from admitted data or completed tools. Never resolve from prose.
	return (match: RegExpExecArray, label: string): string | undefined => {
		const [, , owner, collection, child] = match;
		const project = owner!.toLowerCase();
		if (!child) return projects.has(project) ? '/projects/' + project : undefined;
		const id = child.toLowerCase();
		const kind = collection === 'tasks' ? 'task' : 'document';
		const url = byId.get(id);
		if (url !== undefined) {
			return url?.endsWith(`/${collection}/${id}`) ? url : undefined;
		}
		// A single mistyped UUID digit needs independent confirmation of the entire
		// label, kind and owner. A label alone never creates a route.
		if (projects.has(id)) return;
		const candidate = byLabel.get(`${project}/${kind}/${label}`);
		if (!candidate) return;
		const candidateId = candidate.slice(-id.length);
		if (byId.get(candidateId) !== candidate) return;
		const differences = [...id].filter((digit, i) => digit !== candidateId[i]).length;
		return differences === 1 ? candidate : undefined;
	};
}

/** Check complete inline Markdown record links before publishing the canonical answer. */
export function groundAssistantRecordLinks(answer: string, sources: Sources): string {
	if (!answer.includes('/projects/')) return answer;
	const resolve = linkResolver(sources);
	// Marked supplies raw Markdown but no source offsets. Tag each occurrence in a
	// parsing copy so a link and the same example inside code can never be confused.
	// Only splice a verified, byte-exact span in the untouched original.
	const indexed = answer.replaceAll('/projects/', (prefix, offset) => prefix + offset + '~');
	const unindex = (text: string) => text.replaceAll(/\/projects\/\d+~/g, '/projects/');
	let copied = 0;
	let output = '';
	marked.walkTokens(Lexer.lex(indexed), (token) => {
		if (token.type !== 'link' || !token.raw.startsWith('[')) return;
		const position = /\/projects\/(\d+)~/.exec(token.href);
		if (!position) return;
		const original = unindex(token.href);
		const match = recordRoute.exec(original);
		if (!match) return;
		const raw = unindex(token.raw);
		const boundary = raw.lastIndexOf('](');
		if (boundary < 0) return;
		const offset = raw.indexOf(original, boundary + 2);
		if (offset < 0) return;
		const start = Number(position[1]) - position.index - offset;
		if (start < copied || !answer.startsWith(raw, start)) return;
		const label = raw.slice(1, boundary);
		const url = resolve(match, label);
		const href = url && (match[1] ?? '') + url + match[5];
		if (href?.toLowerCase() === original.toLowerCase()) return;
		output += answer.slice(copied, start);
		output += href ? raw.slice(0, offset) + href + raw.slice(offset + original.length) : label;
		copied = start + raw.length;
	});
	return copied ? output + answer.slice(copied) : answer;
}
