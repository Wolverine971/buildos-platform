// Synthetic Cedar data only. The selector still performs the checkout's own filtering,
// commission and fallback logic. No classifier is called and no text is classified.

const actorId = 'de000000-0000-4000-8000-000000000001';
const taskReads = ['list_onto_tasks', 'get_onto_task_details', 'search_onto_tasks'];
const docReads = [
	'get_onto_document_details',
	'list_onto_documents',
	'search_onto_documents',
	'read_document_section',
	'get_document_outline'
];
const projectReads = [
	'get_onto_project_details',
	'get_project_overview',
	'explore_project',
	'search_project'
];
const scores = {
	1: ['create_onto_project'],
	2: ['create_onto_task', 'link_onto_entities', ...taskReads],
	3: ['create_onto_task', ...taskReads],
	4: ['update_onto_task', ...taskReads],
	5: ['update_onto_task', ...taskReads],
	6: [...taskReads, 'get_onto_project_graph'],
	7: ['create_onto_document', ...docReads],
	8: ['update_onto_document', ...docReads],
	9: ['create_onto_document', ...docReads],
	10: ['list_calendar_events', 'get_project_calendar'],
	11: ['list_calendar_events'],
	13: [
		'search_onto_projects',
		'search_all_projects',
		'list_onto_projects',
		...projectReads,
		...taskReads,
		...docReads
	],
	14: [...projectReads, ...taskReads, ...docReads, 'get_document_tree']
};
function selector(JevToolSelector, n, idx, row) {
	const selected = idx ? (n === 4 ? taskReads : docReads) : scores[n];
	const score = (name) =>
		name === 'current_turn_write_commission'
			? !idx && [1, 2, 4, 5, 7, 8, 9].includes(n)
				? 0.95
				: 0.05
			: selected.includes(name)
				? 0.9
				: n === 9 && !idx && ['update_onto_task', 'update_onto_project'].includes(name)
					? 0.35
					: 0.02;
	return new JevToolSelector({
		mode: 'on',
		apiKey: 'in-memory-fixture',
		onReceipt: (r) => {
			row.selection = r;
		},
		fetchImpl: async (_url, { body }) =>
			Response.json({
				id: 'simulated',
				usage: { input_tokens: 0, output_tokens: 0, cost: 0 },
				answers: Object.fromEntries(
					Object.keys(JSON.parse(body).questions).map((name) => [
						name,
						{ type: 'noul', noul: score(name) }
					])
				)
			})
	});
}
const civil = (x) =>
	typeof x === 'string' && /^\d{4}-\d\d-\d\d$/.test(x) ? x + 'T12:00:00-04:00' : x;
function calendar(a, load) {
	const events = [
		{
			calendar_id: 'personal',
			start_at: '2026-09-14T09:30:00-04:00',
			end_at: '2026-09-14T10:30:00-04:00',
			all_day: false
		},
		{
			calendar_id: 'work',
			start_at: '2026-09-14T12:00:00-04:00',
			end_at: '2026-09-14T13:30:00-04:00',
			all_day: false
		},
		{
			calendar_id: 'personal',
			start_at: '2026-09-14T00:00:00-04:00',
			end_at: '2026-09-15T00:00:00-04:00',
			all_day: true,
			transparency: 'transparent'
		}
	];
	if (a.calendar_scope === 'project')
		return {
			project_calendar: null,
			events: [],
			google_read: {
				mode: 'none',
				coverage: 'complete',
				partial: false,
				source_count: 0,
				successful_source_count: 0,
				failed_source_count: 0,
				source_failures: []
			}
		};
	const covered =
		Date.parse(a.time_min) <= Date.parse('2026-09-14T13:00:00Z') &&
		Date.parse(a.time_max) >= Date.parse('2026-09-14T21:00:00Z') &&
		!a.calendar_id &&
		!a.query;
	if (!covered)
		throw Error(
			'Fixture supports all user calendars for September 14, 2026, 9 AM–5 PM New York only.'
		);
	const result = {
		events: events
			.map((e, i) => {
				const start_at = e.all_day ? e.start_at.slice(0, 10) : e.start_at;
				const end_at = e.all_day ? e.end_at.slice(0, 10) : e.end_at;
				return {
					source: 'google',
					is_synced: false,
					calendar_source_id: e.calendar_id,
					external_event_id: 'event-' + i,
					start_at,
					end_at,
					event: {
						start: e.all_day ? { date: start_at } : { dateTime: start_at },
						end: e.all_day ? { date: end_at } : { dateTime: end_at },
						calendarSummary: e.calendar_id,
						transparency: e.transparency ?? 'opaque'
					}
				};
			})
			.sort((x, y) => Date.parse(x.start_at) - Date.parse(y.start_at)),
		queried_range: {
			time_min: a.time_min,
			time_max: a.time_max,
			timezone: a.timezone ?? 'America/New_York'
		},
		query_scope: a,
		sources: ['personal', 'work'],
		google_read: {
			mode: 'source_aware',
			coverage: 'complete',
			source_count: 2,
			successful_source_count: 2,
			partial: false,
			failed_source_count: 0,
			source_failures: []
		}
	};
	if (a.slot_minutes !== undefined) {
		const { calendarSlotSuggestions } = load(
			'../../packages/agentic-chat-runtime/src/tools/calendar-availability.ts'
		);
		result.slot_suggestions = calendarSlotSuggestions({
			duration: a.slot_minutes,
			buffer: a.buffer_minutes ?? 0,
			timeMin: a.time_min,
			timeMax: a.time_max,
			timezone: result.queried_range.timezone,
			read: result.google_read,
			fullWindow:
				!a.offset &&
				!a.project_id &&
				(!a.limit || a.limit >= result.events.length) &&
				Date.parse(a.time_min) >= Date.parse('2026-09-14T00:00:00-04:00') &&
				Date.parse(a.time_max) <= Date.parse('2026-09-15T00:00:00-04:00'),
			busy: result.events
				.filter((e) => e.event.transparency !== 'transparent')
				.map((e) => ({ start: e.start_at, end: e.end_at }))
		});
	}
	return result;
}
function world(db, load) {
	const { buildRecordHref } = load('@buildos/shared-types');
	const { reconcileLegacyTaskEstimate } = load(
		'../../packages/shared-agent-ops/src/gateway/task-estimate.ts'
	);
	const { syncLegacyDescriptionMirror } = load(
		'../../packages/shared-agent-ops/src/gateway/op-execution-gateway.tasks.ts'
	);
	const { resolveDocumentEdits, summarizeDocumentChange } = load(
		'@buildos/shared-agent-ops/ontology/document-edits'
	);
	const {
		onto_tasks: tasks,
		onto_projects: projects,
		onto_documents: documents,
		onto_edges: edges
	} = db;
	const ref = (kind, r) => ({ ...r, href: buildRecordHref(kind, r.id, r.project_id) });
	const find = (list, id) => {
		const row = list.find((x) => x.id === id);
		if (!row) throw Error('No saved record for id ' + id);
		return row;
	};
	let next = 0;
	const base = () => ({
		id: 'd4000000-0000-4000-8000-' + String(++next).padStart(12, '0'),
		created_by: actorId,
		deleted_at: null,
		created_at: '2026-09-03T15:00:00Z',
		updated_at: '2026-09-03T15:00:00Z'
	});
	function body(doc, a, content = doc.content) {
		if (a.content_source) throw Error('Unsupported parameter: content_source');
		if (a.edits?.length || a.section_edits?.length) {
			if (typeof a.content === 'string') throw Error('Cannot combine edits and content.');
			const result = resolveDocumentEdits({
				project_id: doc.project_id,
				document_id: doc.id,
				content,
				edits: a.edits,
				section_edits: a.section_edits
			});
			if (result.status !== 'resolved') throw Error(JSON.stringify(result.failures));
			return result.next_content;
		}
		if (a.update_strategy === 'append') {
			if (!a.content?.trim()) throw Error('Append requires non-empty content.');
			return content ? content + '\n\n' + a.content : a.content;
		}
		return a.content ?? content;
	}
	const preview = async ({ args: a, baseContent }) => {
		try {
			const doc = find(documents, a.document_id),
				initial = baseContent ?? doc.content,
				next = body(doc, a, initial);
			const change = summarizeDocumentChange({
				project_id: doc.project_id,
				document_id: doc.id,
				before: initial,
				after: next,
				include_revert_patch: false
			});
			if (!change) return { status: 'previewed', next_content: next, preview: null };
			const lines = change.hunks.flatMap((h) =>
				h.lines
					.filter((l) => l.kind !== 'context')
					.map((l) => (l.kind === 'add' ? '+ ' : '- ') + l.text)
			);
			return {
				status: 'previewed',
				next_content: next,
				preview: {
					document_id: doc.id,
					title: doc.title,
					lines_added: change.lines_added,
					lines_removed: change.lines_removed,
					changed_lines: lines.slice(0, 60),
					changed_lines_truncated: change.hunks_truncated || lines.length > 60
				}
			};
		} catch (e) {
			return { status: 'rejected', message: e.message };
		}
	};
	const execute = (name, args, row) => {
		const a = structuredClone(args);
		// Both worker versions drop routing metadata before execution. Preview is version-specific.
		delete a.content_source;
		const pid = a.project_id ?? row.projectId;
		const scoped = (list) => list.filter((r) => !pid || r.project_id === pid);
		const taskList = () => scoped(tasks).map((t) => ref('task', t));
		const docList = () => scoped(documents).map(({ content, ...d }) => ref('document', d));
		const projectList = () =>
			projects.filter((p) => !pid || p.id === pid).map((p) => ref('project', p));
		const overview = () => ({
			projects: projectList(),
			tasks: taskList(),
			documents: docList(),
			relationships: scoped(edges)
		});
		switch (name) {
			case 'request_turn_clarification':
				return { ...a, status: 'clarification_required', requires_user_action: true };
			case 'approve_mutation_batch_review':
				return { ...a, status: 'mutation_batch_review_approved' };
			case 'request_proposal_revision':
				return { ...a, status: 'revision_required' };
			case 'declare_read_only_turn':
				return { ...a, status: 'read_only_declared' };
			case 'list_calendar_events':
				return calendar(a, load);
			case 'get_project_calendar':
				return { project_calendar: null };
			case 'search_all_projects':
			case 'search_project':
			case 'explore_project':
			case 'get_workspace_overview':
			case 'get_onto_project_graph':
			case 'get_project_overview':
				return overview();
			case 'list_onto_projects':
			case 'search_onto_projects':
				return { projects: projectList(), total: projectList().length };
			case 'get_onto_project_details':
				return { project: ref('project', find(projects, pid)) };
			case 'get_onto_task_details':
				return {
					task: ref('task', find(tasks, a.task_id)),
					relationships: scoped(edges).filter((e) =>
						[e.src_id, e.dst_id].includes(a.task_id)
					)
				};
			case 'list_onto_tasks':
			case 'search_onto_tasks':
				return { tasks: taskList(), total: taskList().length };
			case 'list_onto_documents':
			case 'search_onto_documents':
			case 'get_document_tree':
				return { documents: docList(), total: docList().length };
			case 'get_onto_document_details':
			case 'get_document_outline':
			case 'read_document_section':
				return { document: ref('document', find(documents, a.document_id)) };
			case 'create_onto_project': {
				const p = {
					...base(),
					state_key: 'active',
					...a.project,
					start_at: civil(a.project.start_at),
					end_at: civil(a.project.end_at)
				};
				projects.push(p);
				for (const ent of a.entities ?? []) {
					if (ent.kind === 'task') tasks.push({ ...ent, project_id: p.id, ...base() });
					else if (ent.kind === 'event')
						db.onto_events.push({ ...ent, project_id: p.id, ...base() });
					else if (ent.kind === 'document')
						documents.push({
							...ent,
							project_id: p.id,
							...base(),
							content: ent.body_markdown
						});
					else row.unsupported.push('project-entity-' + ent.kind);
				}
				return { project_id: p.id, project: ref('project', p), name: p.name };
			}
			case 'update_onto_project': {
				const p = find(projects, pid);
				Object.assign(p, a);
				return { project: ref('project', p) };
			}
			case 'create_onto_task':
			case 'update_onto_task': {
				const create = name === 'create_onto_task';
				if (create) find(projects, pid);
				const t = create
					? {
							...base(),
							state_key: 'todo',
							priority: 3,
							type_key: 'task.default',
							project_id: pid
						}
					: find(tasks, a.task_id);
				delete a.task_id;
				if (a.project_id && a.project_id !== t.project_id) throw Error('Wrong project.');
				const patch = a.props;
				if (patch) a.props = { ...t.props, ...patch };
				if (!create) {
					syncLegacyDescriptionMirror(t, a, patch);
					reconcileLegacyTaskEstimate(t, a);
				}
				if (a.due_at) a.due_at = civil(a.due_at);
				if (a.calendar_sync === true)
					db.onto_events.push({ ...base(), project_id: t.project_id });
				// A calendar instruction is never persisted as a task column.
				delete a.calendar_sync;
				Object.assign(t, a);
				if (create) tasks.push(t);
				return { task_id: t.id, task: ref('task', t) };
			}
			case 'link_onto_entities': {
				const src = find(tasks, a.src_id),
					dst = find(tasks, a.dst_id);
				if (
					a.src_kind !== 'task' ||
					a.dst_kind !== 'task' ||
					src.project_id !== dst.project_id
				)
					throw Error('Invalid task link');
				const edge = { ...base(), project_id: src.project_id, ...a };
				edges.push(edge);
				return { edge, edge_id: edge.id };
			}
			case 'create_onto_document':
			case 'update_onto_document': {
				const create = name === 'create_onto_document';
				if (create) find(projects, pid);
				const d = create
					? {
							...base(),
							state_key: 'draft',
							type_key: 'document.default',
							project_id: pid,
							content: ''
						}
					: find(documents, a.document_id);
				const content = body(d, a);
				for (const k of ['title', 'description', 'type_key', 'state_key', 'props'])
					if (k in a) d[k] = a[k];
				d.content = content;
				if (create) documents.push(d);
				return { document_id: d.id, document: ref('document', d) };
			}
			default:
				row.unsupported.push(name);
				throw Error('Unsupported fixture tool ' + name);
		}
	};
	return { execute, preview };
}
module.exports = { actorId, selector, world };
