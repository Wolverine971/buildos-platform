// apps/worker/src/workers/project-loop/reviewContext.ts
import {
	MAX_PROJECT_LOOP_CONTEXT_DOCUMENTS,
	buildProjectLoopParentMap,
	projectLoopDocumentRecencyMs,
	summarizeProjectLoopDocTree
} from '@buildos/shared-agent-ops';
import {
	START_HERE_DOCUMENT_TYPE_KEY,
	readStartHereAuthoredSections
} from '@buildos/shared-agent-ops/ontology/start-here';
import { parseProjectGraphContext } from '@buildos/shared-types';
import { supabase } from '../../lib/supabase';
import type { LoopContext, LoopDocument, LoopStartHere, LoopTask } from './generators';
import { loadPriorDecisions } from './reviewDecisions';
import { parseDateMs } from './reviewValues';

/** Older live documents listed compactly beyond the full-description window. */
const MAX_COMPACT_CONTEXT_DOCUMENTS = 200;

export async function loadLoopContext(projectId: string): Promise<LoopContext | null> {
	const { data: projectRow, error: projectError } = await supabase
		.from('onto_projects')
		.select(
			'id, name, description, type_key, kind, doc_structure, shared_folder_document_id, deleted_at, archived_at'
		)
		.eq('id', projectId)
		.maybeSingle();

	if (projectError) throw new Error(`Failed to load project: ${projectError.message}`);
	if (!projectRow || projectRow.deleted_at || projectRow.archived_at) return null;
	// The Workspace (loose items) isn't a project: no paid reviews or audits, whatever queued them.
	if (projectRow.kind === 'workspace') return null;

	const { data: graphData, error: graphError } = await supabase.rpc(
		'load_project_graph_context',
		{ p_project_id: projectId }
	);
	if (graphError) throw new Error(`Failed to load project graph: ${graphError.message}`);

	const graph = parseProjectGraphContext(graphData);
	// Tree-archived documents keep deleted_at null (tasker 113); they are not live work.
	const rawDocsAll = graph.documents.filter((doc) => doc.state_key !== 'archived');
	const rawTasks = graph.tasks;
	const rawGoals = graph.goals;
	const rawEdges = graph.edges;
	const [priorDecisions, documentFacts] = await Promise.all([
		loadPriorDecisions(projectId),
		loadDocumentFacts(projectId)
	]);

	const parentMap = buildProjectLoopParentMap(projectRow.doc_structure);
	// Titles for the whole tree stay complete so the doc-tree summary never
	// degrades to raw UUIDs, but the document list fed into generator prompts is
	// capped to the most-recently-updated N (audit §6 / Tier 1 #8).
	const titleById = new Map<string, string>(
		rawDocsAll.map((document) => [document.id, document.title || 'Untitled'])
	);
	const byRecency = [...rawDocsAll].sort(
		(a, b) => projectLoopDocumentRecencyMs(b) - projectLoopDocumentRecencyMs(a)
	);
	const toLoopDocument = (d: (typeof rawDocsAll)[number]): LoopDocument => {
		const facts = documentFacts.get(d.id);
		return {
			id: d.id,
			title: d.title ?? 'Untitled',
			type_key: d.type_key ?? null,
			state_key: d.state_key ?? null,
			description: d.description ?? null,
			updated_at: d.updated_at ?? d.created_at ?? null,
			parent_id: parentMap.get(d.id) ?? null,
			...(facts ? { content_chars: facts.content_chars, is_public: facts.is_public } : {})
		};
	};
	// The most recent documents in full; every other live document as one compact line, so
	// the stalest ones stay in view (tasker 112).
	const documents = byRecency.slice(0, MAX_PROJECT_LOOP_CONTEXT_DOCUMENTS).map(toLoopDocument);
	const moreDocuments = byRecency
		.slice(
			MAX_PROJECT_LOOP_CONTEXT_DOCUMENTS,
			MAX_PROJECT_LOOP_CONTEXT_DOCUMENTS + MAX_COMPACT_CONTEXT_DOCUMENTS
		)
		.map(toLoopDocument);
	const startHereDocumentId =
		byRecency.find((doc) => doc.type_key === START_HERE_DOCUMENT_TYPE_KEY)?.id ?? null;

	const goalNameById = new Map<string, string>(
		rawGoals.map((goal) => [goal.id, goal.name || goal.goal || 'Untitled goal'])
	);
	const goalNamesByTaskId = new Map<string, Set<string>>();
	for (const edge of rawEdges) {
		// Tasks reach goals as task→supports_goal→goal or goal→has_task→task.
		if (edge?.rel !== 'supports_goal' && edge?.rel !== 'has_task') continue;
		const taskId =
			edge.src_kind === 'task' ? edge.src_id : edge.dst_kind === 'task' ? edge.dst_id : null;
		const goalId =
			edge.src_kind === 'goal' ? edge.src_id : edge.dst_kind === 'goal' ? edge.dst_id : null;
		if (typeof taskId !== 'string' || typeof goalId !== 'string') continue;
		const goalName = goalNameById.get(goalId);
		if (!goalName) continue;
		const next = goalNamesByTaskId.get(taskId) ?? new Set<string>();
		next.add(goalName);
		goalNamesByTaskId.set(taskId, next);
	}

	const tasks: LoopTask[] = rawTasks
		.filter((t) => t.state_key !== 'done')
		.sort((a, b) => {
			const bMs = parseDateMs(b.updated_at ?? b.created_at) ?? 0;
			const aMs = parseDateMs(a.updated_at ?? a.created_at) ?? 0;
			return bMs - aMs || String(a.title ?? '').localeCompare(String(b.title ?? ''));
		})
		.slice(0, 20)
		.map((t) => ({
			id: t.id,
			title: t.title ?? 'Untitled',
			description: t.description ?? null,
			type_key: t.type_key ?? null,
			state_key: t.state_key ?? null,
			priority: typeof t.priority === 'number' ? t.priority : null,
			start_at: t.start_at ?? null,
			due_at: t.due_at ?? null,
			updated_at: t.updated_at ?? t.created_at ?? null,
			goal_names: Array.from(goalNamesByTaskId.get(t.id) ?? []).sort()
		}));

	return {
		projectId,
		projectName: projectRow.name ?? 'Untitled project',
		projectDescription: projectRow.description ?? null,
		projectTypeKey: projectRow.type_key ?? null,
		goals: rawGoals
			.filter((g) => g.state_key !== 'archived')
			.slice(0, 10)
			.map((g) => ({
				id: g.id,
				name: g.name ?? g.goal ?? 'Untitled goal',
				description: g.description ?? null,
				state_key: g.state_key ?? null
			})),
		documents,
		moreDocuments,
		startHereDocumentId,
		sharedFolderDocumentId: projectRow.shared_folder_document_id ?? null,
		docStructureSummary: summarizeProjectLoopDocTree(projectRow.doc_structure, titleById),
		tasks,
		priorDecisions,
		plans: [...graph.plans]
			.sort((a, b) => (parseDateMs(a.created_at) ?? 0) - (parseDateMs(b.created_at) ?? 0))
			.slice(0, 20)
			.map((plan) => ({
				name: plan.name ?? 'Untitled plan',
				state_key: plan.state_key ?? null
			})),
		startHere: await loadLoopStartHere(projectId)
	};
}

/**
 * Body size and public-page flag for every live document (tasker 112), so the checks can see
 * empty placeholders and know an archive would touch a published page. A failed read (for
 * example before the migration is applied) only loses these two facts.
 */
async function loadDocumentFacts(
	projectId: string
): Promise<Map<string, { content_chars: number; is_public: boolean }>> {
	try {
		// project_review_document_facts is newer than the generated database types.
		const { data, error } = await (
			supabase as unknown as {
				rpc: (
					name: string,
					args: Record<string, unknown>
				) => Promise<{ data: unknown; error: { message: string } | null }>;
			}
		).rpc('project_review_document_facts', { p_project_id: projectId });
		if (error) throw new Error(error.message);
		const facts = new Map<string, { content_chars: number; is_public: boolean }>();
		for (const row of Array.isArray(data) ? (data as Array<Record<string, unknown>>) : []) {
			if (typeof row.document_id !== 'string') continue;
			facts.set(row.document_id, {
				content_chars: typeof row.content_chars === 'number' ? row.content_chars : 0,
				is_public: row.is_public === true
			});
		}
		return facts;
	} catch (error) {
		console.warn(
			`[ProjectLoops] Document facts unavailable for ${projectId}:`,
			error instanceof Error ? error.message : error
		);
		return new Map();
	}
}

/** START HERE's authored sections: where the project is, for the next-action judgment. */
async function loadLoopStartHere(projectId: string): Promise<LoopStartHere | null> {
	// START HERE only sharpens the brief; a failed read never fails the review.
	try {
		const { data, error } = await supabase
			.from('onto_documents')
			.select('content')
			.eq('project_id', projectId)
			.eq('type_key', START_HERE_DOCUMENT_TYPE_KEY)
			.is('deleted_at', null)
			.order('updated_at', { ascending: false })
			.limit(1)
			.maybeSingle();
		if (error || !data?.content) return null;
		const sections = readStartHereAuthoredSections(data.content);
		return {
			currentState: sections['Current state'] ?? null,
			decisions: sections.Decisions ?? null,
			openQuestions: sections['Open questions'] ?? null
		};
	} catch {
		return null;
	}
}
